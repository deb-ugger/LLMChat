import ePub from "@likecoin/epub-ts";
import type { RenderTask } from "pdfjs-dist";
import { detectDocKind, readFileBytes } from "./localDocFile";
import { LocalPaddleOcr } from "./ocr/paddleOcr";
import { PDF_DOCUMENT_OPTIONS, extractPdfPage } from "./pdfPageExtraction";
import { getDocument } from "./pdfjsBootstrap";
import { mediaChoice, mediaFlag, mediaPath, type MediaArgs, type MediaTask } from "./mediaCommands";

export function documentRange(args: MediaArgs, total: number) {
  const first = Number(args.page ?? 1);
  const last = args.endPage === "last" ? total : Number(args.endPage ?? first);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < first || last > total)
    throw new Error("页码或章节序号范围无效，当前文档共 " + total + " 页或章");
  return { first, last };
}

export async function processDocument(args: MediaArgs, task: MediaTask, defaults: { ocr: string },
  consume: (text: string, translate: boolean) => Promise<string>) {
  const { signal, report } = task;
  const translate = mediaFlag(args.translate, true);
  const rows: { page: number; text: string; translation?: string; href?: string }[] = [];
  const collect = async (total: number, read: (page: number) => Promise<{ text: string; href?: string }>) => {
    const { first, last } = documentRange(args, total);
    for (let page = first; page <= last; page++) {
      signal.throwIfAborted();
      report("正在提取第 " + page + " 页或章", page - first, last - first + 1);
      const item = await read(page);
      signal.throwIfAborted();
      if (item.text.trim()) {
        if (translate) report("正在翻译第 " + page + " 页或章");
        const output = await consume(item.text, translate);
        rows.push({ page, text: item.text, href: item.href, translation: translate ? output : undefined });
      }
      signal.throwIfAborted();
    }
  };
  if (args.text !== undefined) {
    if (args.path !== undefined || typeof args.text !== "string" || !args.text.trim())
      throw new Error("只能指定非空 text 或文档 path 之一");
    const text = args.text;
    await collect(1, async () => ({ text }));
  } else {
    const path = mediaPath(args.path, ["pdf", "epub"]);
    const bytes = await readFileBytes(path);
    signal.throwIfAborted();
    if (detectDocKind(path) === "epub") {
      const book = ePub(bytes);
      try {
        await book.opened;
        await collect(book.spine.length, async page => {
          const section = book.spine.get(page - 1);
          if (!section) throw new Error("章节不存在");
          try {
            const root = await section.load(book.load.bind(book), signal);
            const body = root.querySelector("body") ?? root;
            body.querySelectorAll("script,style,noscript").forEach(element => element.remove());
            body.querySelectorAll("p,br,div,li,tr,h1,h2,h3,h4,h5,h6").forEach(element => element.after("\n"));
            return { text: (body.textContent || "").replace(/\n\s*\n/g, "\n").trim(), href: section.href };
          } finally { section.unload(); }
        });
      } finally { book.destroy(); }
    } else {
      const method = mediaChoice(args.method, ["smart", "native", "ocr", "mixed"] as const, "smart");
      const mode = mediaChoice(args.ocr, ["fast", "precise", "english"] as const,
        defaults.ocr === "english" || defaults.ocr === "precise" ? defaults.ocr : "fast");
      const loading = getDocument({ data: bytes, ...PDF_DOCUMENT_OPTIONS });
      const render: { renderTask: RenderTask | null } = { renderTask: null };
      let engine: LocalPaddleOcr | undefined;
      let release: Promise<unknown> | undefined;
      const close = () => {
        render.renderTask?.cancel();
        return release ??= Promise.allSettled([loading.destroy(), engine?.dispose()]);
      };
      signal.addEventListener("abort", close, { once: true });
      try {
        const pdf = await loading.promise;
        signal.throwIfAborted();
        await collect(pdf.numPages, page => extractPdfPage(pdf, page, method, mode, render, () => signal.throwIfAborted(),
          async () => engine ??= new LocalPaddleOcr(mode), report));
      } finally {
        signal.removeEventListener("abort", close);
        await close();
      }
    }
  }
  if (!rows.length) throw new Error("没有提取到正文");
  return { data: { pages: rows }, text: rows.map(row => row.translation ?? row.text).join("\n\n") };
}
