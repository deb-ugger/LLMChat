import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { OCR_MODE_LABELS, type LocalPaddleOcr, type PaddleOcrLine, type normalizeOcrMode } from "./ocr/paddleOcr";
import { planPdfOcrTiles, tileOwnsLine } from "./ocr/pdfOcrLayout";
import { collectPageImageRects } from "./pdfImages";
import { buildStructuredPdfText, extractNativePdfLines, mergeMixedPdfLines, nativeTextLooksUsable,
  paddleLinesToPdfLines, planMixedPdfTiles, type PixelRect } from "./pdfOcr";

export const PDF_DOCUMENT_OPTIONS = {
  cMapUrl: `${import.meta.env.BASE_URL}cmaps/`,
  cMapPacked: true,
  standardFontDataUrl: `${import.meta.env.BASE_URL}standard_fonts/`,
} as const;

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("无法生成 PDF 页面图片"))),
      "image/png",
    );
  });
}

// A header and footer can exceed the native text threshold on their own.
// Only admit a body image if it contains separate rows of strokes on light paper.
function hasPrintedRows({ data, width, height }: ImageData): boolean {
  let paper = 0, rows = 0, active = 0, blank = 0;
  for (let y = 0; y < height; y++) {
    let strokes = 0, inInk = false;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const lightness = (data[i] + 2 * data[i + 1] + data[i + 2]) / 4;
      if (lightness > 210) paper++;
      if (lightness < 170 && !inInk) strokes++;
      inInk = lightness < 170;
    }
    if (strokes >= 6) {
      if (++active === 3) rows++;
      blank = 0;
    } else if (++blank >= 3) {
      active = 0;
    }
  }
  return rows >= 2 && paper >= width * height * 0.75;
}

export async function extractPdfPage(pdf: PDFDocumentProxy, currentPage: number,
  method: "native" | "smart" | "mixed" | "ocr", mode: ReturnType<typeof normalizeOcrMode>,
  task: { renderTask: RenderTask | null }, checkCurrent: () => void, getEngine: () => Promise<LocalPaddleOcr>,
  report: (text: string) => void) {
  const forceOcr = method === "ocr";
  const page = await pdf.getPage(currentPage);
  checkCurrent();
  const unitViewport = page.getViewport({ scale: 1 });
  const imagePdfRects = forceOcr ? [] : await collectPageImageRects(page).catch(error => {
    if (method === "mixed") throw error;
    return [];
  });
  checkCurrent();
  const toPixelRects = (scale: number, rects = imagePdfRects): PixelRect[] => {
    const viewport = page.getViewport({ scale });
    return rects.map((rect) => {
      const [x1, y1] = viewport.convertToViewportPoint(rect.xMin, rect.yMin);
      const [x2, y2] = viewport.convertToViewportPoint(rect.xMax, rect.yMax);
      return {
        x0: Math.min(x1, x2),
        y0: Math.min(y1, y2),
        x1: Math.max(x1, x2),
        y1: Math.max(y1, y2),
      };
    });
  };

  const nativeLines = forceOcr ? [] : await extractNativePdfLines(page);
  checkCurrent();
  const longestSide = Math.max(unitViewport.width, unitViewport.height);
  const unitRects = toPixelRects(1);
  const coverage = unitRects.map(rect => {
    const width = Math.min(unitViewport.width, rect.x1) - Math.max(0, rect.x0);
    const height = Math.min(unitViewport.height, rect.y1) - Math.max(0, rect.y0);
    return Math.max(0, width) * Math.max(0, height) / (unitViewport.width * unitViewport.height);
  });
  const isScannedPage = coverage.some(ratio => ratio >= 0.68);
  const usable = method === "smart" && nativeTextLooksUsable(nativeLines);
  let scanRects = method === "mixed" ? imagePdfRects : [];
  if (method === "smart" && (usable || !isScannedPage) && !nativeLines.some(line =>
    line.y1 > unitViewport.height * 0.12 && line.y0 < unitViewport.height * 0.88)) {
    // Probe at bounded resolution. Keep the existing full-page scan path and
    // do not load an OCR engine for a native page containing a photograph.
    const candidates = imagePdfRects.filter((_, index) => coverage[index] >= 0.2);
    if (candidates.length) {
      const viewport = page.getViewport({ scale: 960 / longestSide });
      const areas = toPixelRects(viewport.scale, candidates);
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
      if (!context) throw new Error("无法创建 PDF 页面预览");
      try {
        task.renderTask = page.render({ canvasContext: context, viewport });
        await task.renderTask.promise;
        checkCurrent();
        scanRects = candidates.filter((_, index) => {
          const { x0, y0, x1, y1 } = areas[index];
          const x = Math.max(0, Math.floor(x0)), y = Math.max(0, Math.floor(y0));
          const width = Math.min(canvas.width, Math.ceil(x1)) - x;
          const height = Math.min(canvas.height, Math.ceil(y1)) - y;
          return hasPrintedRows(context.getImageData(x, y, width, height));
        });
      } finally {
        task.renderTask = null;
        canvas.width = canvas.height = 0;
      }
    }
  }
  const mixed = scanRects.length > 0;
  if (!mixed && (method === "native" || method === "mixed" || usable)) {
    const structured = buildStructuredPdfText(
      nativeLines,
      unitViewport.width,
      unitViewport.height,
      unitRects,
    );
    const status = `第 ${currentPage} 页使用原生文字层 · ${structured.keptLines} 行${
      structured.listItems ? ` · ${structured.listItems} 个列表项` : ""
    }${structured.tableCount ? ` · ${structured.tableCount} 个表格/${structured.tableRows} 行` : ""
    }${structured.removedPageNumbers ? ` · 已排除 ${structured.removedPageNumbers} 个页码` : ""}${
      structured.removedImageLines ? ` · 已排除 ${structured.removedImageLines} 行图片文字` : ""
    }`;
    return { text: structured.text, status };
  }

  const renderScale = Math.min(4, Math.max(2.5, 2800 / Math.max(1, longestSide)));
  const viewport = page.getViewport({ scale: renderScale });
  const pageWidth = Math.max(1, Math.ceil(viewport.width));
  const pageHeight = Math.max(1, Math.ceil(viewport.height));
  const imageRects = toPixelRects(renderScale, mixed ? scanRects : imagePdfRects);
  const excludedImageRects = mixed || isScannedPage ? [] : imageRects;
  const engine = await getEngine();
  checkCurrent();
  const lines: PaddleOcrLine[] = [];
  const tiles = mixed ? planMixedPdfTiles(imageRects, pageWidth, pageHeight) : planPdfOcrTiles(pageWidth, pageHeight);
  for (let index = 0; index < tiles.length; index += 1) {
    checkCurrent();
    const tile = tiles[index];
    const canvas = document.createElement("canvas");
    canvas.width = tile.width;
    canvas.height = tile.height;
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("无法创建 PDF OCR 画布");
    try {
      task.renderTask = page.render({
        canvasContext: context, viewport,
        transform: [1, 0, 0, 1, -tile.x, -tile.y],
      });
      await task.renderTask.promise;
      task.renderTask = null;
      checkCurrent();
      context.fillStyle = "#fff";
      for (const rect of excludedImageRects) {
        context.fillRect(
          rect.x0 - tile.x - 2, rect.y0 - tile.y - 2,
          rect.x1 - rect.x0 + 4, rect.y1 - rect.y0 + 4,
        );
      }
      const blob = await canvasToPngBlob(canvas);
      // The PNG now owns the pixels; release the raster before OCR decodes it.
      canvas.width = canvas.height = 0;
      checkCurrent();
      report(`正在使用${OCR_MODE_LABELS[mode]}识别第 ${currentPage} 页${tiles.length > 1 ? ` · 分块 ${index + 1}/${tiles.length}` : ""}…`);
      const recognition = await engine.recognize(blob);
      checkCurrent();
      for (const line of recognition.lines) {
        if (tileOwnsLine(tile, line)) lines.push({
          ...line,
          x0: line.x0 + tile.x, x1: line.x1 + tile.x,
          y0: line.y0 + tile.y, y1: line.y1 + tile.y,
        });
      }
    } finally {
      task.renderTask = null;
      canvas.width = canvas.height = 0;
    }
  }
  const scanned = paddleLinesToPdfLines(lines);
  const structured = buildStructuredPdfText(
    mixed ? mergeMixedPdfLines(nativeLines, scanned, renderScale) : scanned,
    pageWidth,
    pageHeight,
    excludedImageRects,
  );
  const status = `第 ${currentPage} 页使用${mixed ? "原生文字层与" : ""}${OCR_MODE_LABELS[mode]} · ${structured.keptLines} 行${
    structured.listItems ? ` · ${structured.listItems} 个列表项` : ""
  }${structured.tableCount ? ` · ${structured.tableCount} 个表格/${structured.tableRows} 行` : ""
  }${structured.removedPageNumbers ? ` · 已排除 ${structured.removedPageNumbers} 个页码` : ""}${
    excludedImageRects.length ? ` · 已屏蔽 ${excludedImageRects.length} 个图片区域` : ""
  }`;
  return { text: structured.text, status };
}
