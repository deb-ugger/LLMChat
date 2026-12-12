import type { ChatModelConnection } from "../api";
import { hunyuanOcrPrompt, isLocalHunyuanOcr, parseHunyuanOcrRegions } from "../gameHunyuanOcr";
import { parseGameImageRegions } from "../gameImageModel";
import { requestGameModelJson } from "../gameModelRequest";
import { localModelConnectionError, prepareLocalModelService } from "../localModelService";
import { loadLocalModelProfiles, resolveFeatureLlm } from "../modelPresets";
import { modelProviderLabel } from "../gameLlamaReview";
import { gameOcrReadingOrder, type GameOcrLine } from "../imageTextRules";
import { planPdfOcrTiles, tileOwnsLine, type PdfOcrTile } from "./pdfOcrLayout";

const ocrPrompt = '逐行抄录图片中实际可见的文字，保留语言、标点和阅读顺序，不翻译或解释。返回 {"regions":[{"text":"原文","confidence":95,"x0":100,"y0":100,"x1":400,"y1":180}]}。坐标相对于整张图片，左上 0,0，右下 1000,1000。confidence 为 0–100。无可读文字时返回 {"regions":[]}。';

type Candidate = { line: GameOcrLine; tile: PdfOcrTile; clipped: boolean; owned: boolean };

// Retain only parsed text for an explicit retry of the same failed file. A
// successful recognition must not change the meaning of "重新识别".
const interrupted = new WeakMap<Blob, { profile: string; completed: number; result: Candidate[] }>();

export function isJunkText(text: string) {
  const t = text.trim();
  if (!t || /^双击查看图片[。.!！]?$/u.test(t)) return true;
  // Keep short labels in every script, as well as standalone code tokens.
  return t.length < 4 && !/[\p{L}\p{N}{};()<>[\]=]|::|->/u.test(t);
}

export function imageOcrBounds(line: Pick<GameOcrLine, "x0" | "y0" | "x1" | "y1">, width: number, height: number) {
  const x = Math.max(0, line.x0 / width), y = Math.max(0, line.y0 / height);
  const w = Math.min(1, line.x1 / width) - x, h = Math.min(1, line.y1 / height) - y;
  return { x, y, w, h, vertical: h * height > w * width * 1.2 };
}

// A long line may span more than one tile. Only join when the two cut ends
// actually agree on the characters drawn in their shared area.
function joinCutLine(previous: Candidate, tile: PdfOcrTile, line: GameOcrLine) {
  const other = previous.line;
  const across = tile.y === previous.tile.y && tile.x > previous.tile.x &&
    line.x0 <= tile.x + 2 && other.x1 >= previous.tile.x + previous.tile.width - 2;
  const down = tile.x === previous.tile.x && tile.y > previous.tile.y &&
    line.y0 <= tile.y + 2 && other.y1 >= previous.tile.y + previous.tile.height - 2;
  if (!across && !down) return;
  const first = across ? [other.y0, other.y1] : [other.x0, other.x1];
  const second = across ? [line.y0, line.y1] : [line.x0, line.x1];
  const overlap = Math.min(first[1], second[1]) - Math.max(first[0], second[0]);
  if (overlap < .75 * Math.max(first[1] - first[0], second[1] - second[0])) return;
  const left = other.text.trimEnd(), right = line.text.trimStart();
  for (let i = Math.min(left.length, right.length) - 1; i >= 2; i--) {
    const shared = right.slice(0, i);
    if (!left.endsWith(shared) || !/\p{L}.*\p{L}/u.test(shared)) continue;
    return { ...line, text: left + right.slice(i), x0: Math.min(other.x0, line.x0), y0: Math.min(other.y0, line.y0),
      x1: Math.max(other.x1, line.x1), y1: Math.max(other.y1, line.y1),
      confidence: other.confidence === null || line.confidence === null ? null : Math.min(other.confidence, line.confidence) };
  }
}

// Keep detections seen only in the overlap. A cropped fragment can have a different
// centre from the complete line, so ownership alone would drop or duplicate it.
function addTileLines(result: Candidate[], tile: PdfOcrTile, lines: GameOcrLine[], bitmap: ImageBitmap) {
  for (const row of lines) {
    const clipped = (tile.x > 0 && row.x0 <= 2) || (tile.y > 0 && row.y0 <= 2) ||
      (tile.x + tile.width < bitmap.width && row.x1 >= tile.width - 2) ||
      (tile.y + tile.height < bitmap.height && row.y1 >= tile.height - 2);
    const owned = tileOwnsLine(tile, row);
    const line = { ...row, x0: row.x0 + tile.x, x1: row.x1 + tile.x, y0: row.y0 + tile.y, y1: row.y1 + tile.y };
    const nearSeam = row.x0 <= (tile.coreX0 - tile.x) * 2 || row.y0 <= (tile.coreY0 - tile.y) * 2;
    let joined: GameOcrLine | undefined;
    const duplicate = !nearSeam ? -1 : result.findIndex(previous => {
      if (previous.tile === tile) return false;
      const other = previous.line;
      const w = Math.min(line.x1, other.x1) - Math.max(line.x0, other.x0);
      const h = Math.min(line.y1, other.y1) - Math.max(line.y0, other.y0);
      if (w <= 0 || h <= 0) return false;
      if (clipped && previous.clipped && line.text !== other.text) {
        joined = joinCutLine(previous, tile, line);
        if (joined) return true;
      }
      const previousArea = (other.x1 - other.x0) * (other.y1 - other.y0);
      const area = (line.x1 - line.x0) * (line.y1 - line.y0);
      if (w * h < .65 * Math.min(previousArea, area)) return false;
      // Almost identical boxes can disagree by one glyph. Keep one reading
      // instead of translating the same pixels twice.
      if (w * h >= .8 * (area + previousArea - w * h)) return true;
      const a = line.text.normalize("NFKC").replace(/\s/g, "");
      const b = other.text.normalize("NFKC").replace(/\s/g, "");
      return a === b || (clipped && b.includes(a)) || (previous.clipped && a.includes(b));
    });
    if (duplicate < 0) result.push({ line, tile, clipped, owned });
    else if (joined) result[duplicate] = { line: joined, tile, clipped, owned };
    else {
      const previous = result[duplicate];
      if (previous.clipped !== clipped ? !clipped : previous.owned !== owned ? owned :
        (line.confidence ?? 0) > (previous.line.confidence ?? 0)) result[duplicate] = { line, tile, clipped, owned };
    }
  }
}

export async function recognizeImageWithModel(settings: ChatModelConnection, model: string, input: Blob, signal: AbortSignal, report: (text: string) => void) {
  const profile = loadLocalModelProfiles()[model];
  const special = isLocalHunyuanOcr(model, profile);
  const connection = resolveFeatureLlm(settings, model);
  const profileKey = JSON.stringify([connection.apiUrl, model, special]);
  const saved = interrupted.get(input);
  interrupted.delete(input);
  const resume = saved?.profile === profileKey ? saved : undefined;
  const result = resume?.result ?? [];
  let completed = resume?.completed ?? 0;
  try {
    signal.throwIfAborted();
    const canvas = document.createElement("canvas");
    const bitmap = await createImageBitmap(input);
    try {
      const tiles = planPdfOcrTiles(bitmap.width, bitmap.height, 1600);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("无法读取图片");
      signal.throwIfAborted();
      await prepareLocalModelService(connection, text => { if (text && !signal.aborted) report(text); }, signal);
      signal.throwIfAborted();
      if (completed) report(`已复用 ${completed} 个识别完成的分块`);
      for (; completed < tiles.length; completed++) {
        signal.throwIfAborted();
        const tile = tiles[completed];
        report(tiles.length === 1 ? "正在使用大模型识字与定位…" : `正在识字与定位 · 分块 ${completed + 1} / ${tiles.length}`);
        const { x, y, width, height } = tile;
        canvas.width = width;
        canvas.height = height;
        ctx.drawImage(bitmap, x, y, width, height, 0, 0, width, height);
        const image = canvas.toDataURL("image/png");
        canvas.width = canvas.height = 0;
        const value = await requestGameModelJson(settings, model, special ? hunyuanOcrPrompt : ocrPrompt, signal,
          image, "game-images", (text, level) => { if (level === "info" && !signal.aborted) report(text); }, { role: "recognize" });
        signal.throwIfAborted();
        const lines = special ? parseHunyuanOcrRegions(value, width, height) : parseGameImageRegions(value, width, height);
        if (tiles.length === 1) return { width, height, lines };
        addTileLines(result, tile, lines, bitmap);
      }
      return { width: bitmap.width, height: bitmap.height, lines: gameOcrReadingOrder(result.map(item => item.line)) };
    } finally {
      canvas.width = canvas.height = 0;
      bitmap.close();
    }
  } catch (error) {
    signal.throwIfAborted();
    if (completed) interrupted.set(input, { profile: profileKey, completed, result });
    const detail = localModelConnectionError(error, modelProviderLabel(model, profile));
    if (detail) throw new Error(detail, { cause: error });
    throw error;
  }
}
