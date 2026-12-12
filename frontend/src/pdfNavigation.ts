import type { PDFDocumentProxy } from "./pdfjsBootstrap";
import type { DocOutlineNode } from "./components/DocOutlineTree";

export async function resolveDestPage(
  pdf: PDFDocumentProxy,
  dest: unknown,
): Promise<number | null> {
  try {
    let explicit: unknown = dest;
    if (explicit == null) return null;
    if (typeof explicit === "string") {
      explicit = await pdf.getDestination(explicit);
    } else if (
      typeof explicit === "object" &&
      explicit !== null &&
      "then" in explicit &&
      typeof (explicit as Promise<unknown>).then === "function"
    ) {
      explicit = await (explicit as Promise<unknown>);
      if (typeof explicit === "string") {
        explicit = await pdf.getDestination(explicit);
      }
    }
    if (!Array.isArray(explicit) || explicit.length === 0) return null;

    const destRef = explicit[0];
    let pageIndex: number;
    if (typeof destRef === "number") {
      pageIndex = destRef;
    } else {
      pageIndex = await pdf.getPageIndex(destRef as never);
    }
    if (!Number.isFinite(pageIndex) || pageIndex < 0) return null;
    return pageIndex + 1;
  } catch {
    return null;
  }
}

export async function buildOutline(
  pdf: PDFDocumentProxy,
  items: Awaited<ReturnType<PDFDocumentProxy["getOutline"]>>,
  pageLabels: string[] | null,
): Promise<DocOutlineNode[]> {
  if (!items) return [];
  const result: DocOutlineNode[] = [];
  for (const item of items) {
    const pageNumber = await resolveDestPage(pdf, item.dest);
    result.push({
      title: item.title || "（无标题）",
      pageNumber,
      pageLabel: pageNumber == null ? null : pageDisplayLabel(pageLabels, pageNumber),
      dest: item.dest,
      items: await buildOutline(pdf, item.items, pageLabels),
    });
  }
  return result;
}

export function pageDisplayLabel(
  pageLabels: string[] | null,
  pageIndex: number,
): string | null {
  if (pageIndex < 1 || !pageLabels?.length) return null;
  const label = pageLabels[pageIndex - 1];
  if (!label || label === String(pageIndex)) return null;
  return label;
}

/** PDF page index: positive integer only (never Roman page-labels like "i"). */
export function sanitizePdfPage(n: unknown, fallback = 1): number {
  const v = typeof n === "number" ? n : Number.parseInt(String(n ?? ""), 10);
  if (!Number.isFinite(v) || v < 1) return fallback;
  return Math.floor(v);
}
