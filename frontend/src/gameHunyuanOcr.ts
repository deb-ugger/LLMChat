import type { ModelProfile } from "./modelPresets";
import type { GameOcrLine } from "./imageTextRules";

// HunyuanOCR-1.5 spotting_json uses normalized boxes and supplies no score.
// https://github.com/Tencent-Hunyuan/HunyuanOCR/blob/main/inference/utils/tasks.py
export const hunyuanOcrPrompt = '检测并识别图中所有的文字行，请按从上到下、从左到右的阅读顺序进行识别。 输出格式为 JSON 数组，每个元素必须包含："box": [xmin, ymin, xmax, ymax]（坐标需归一化到 [0, 1000] 范围内）；"text": "识别出的文字内容"。 注意：请直接输出 JSON 数组，不要包含任何多余的描述性文字。';

export function isLocalHunyuanOcr(model: string, profile?: ModelProfile) {
  if (profile?.runtime !== "llama.cpp" || !/(?:^|[\/_-])hunyuanocr-1\.5(?:$|[-_.:])/i.test(model)) return false;
  try {
    const url = new URL(profile.apiUrl);
    return url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname) &&
      !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}

// The spotting model can transcribe rows of controls as geometric glyphs.
// Keep the raw parser lossless for document OCR and redraw verification.
export function gameHunyuanTextLines(lines: GameOcrLine[]) {
  return lines.filter(({ text }) => {
    const compact = text.replace(/\s/gu, "");
    return !/^(?:[□▯◯●○▲▸]+|·{4,})$/u.test(compact);
  });
}

export function parseHunyuanOcrRegions(value: unknown, width: number, height: number): GameOcrLine[] {
  if (!Array.isArray(value)) throw new Error("HunyuanOCR 未返回文字定位数组");
  return value.map((item: unknown, index) => {
    const row = item as { text?: unknown; box?: unknown } | null;
    if (!row || typeof row.text !== "string" || !row.text.trim() || !Array.isArray(row.box) || row.box.length !== 4 ||
      !row.box.every((edge: unknown) => typeof edge === "number" && Number.isFinite(edge) && edge >= 0 && edge <= 1000))
      throw new Error(`HunyuanOCR 第 ${index + 1} 个文字区域格式无效`);
    const [x0, y0, x1, y1] = row.box as number[];
    if (x0 >= x1 || y0 >= y1) throw new Error(`HunyuanOCR 第 ${index + 1} 个文字区域宽高无效`);
    return { text: row.text.trim(), confidence: null, x0: x0 * width / 1000, y0: y0 * height / 1000,
      x1: x1 * width / 1000, y1: y1 * height / 1000 };
  });
}
