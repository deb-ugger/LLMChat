import type { GameOcrLine } from "./imageTextRules";

// Match the half-to-even rounding used by the image evaluation pipeline.
function nearest(value: number) {
  const low = Math.floor(value);
  return value - low === .5 && low % 2 === 0 ? low : Math.round(value);
}

let jis: Set<string> | undefined;
function shiftJisCharacters() {
  if (jis) return jis;
  // Only JIS X 0208 rows, excluding the Windows Shift-JIS vendor additions.
  const bytes: number[] = [];
  for (let lead = 0x81; lead <= 0xea; lead++) {
    if (lead > 0x84 && lead < 0x88 || lead > 0x9f && lead < 0xe0) continue;
    for (let trail = 0x40; trail <= 0xfc; trail++) {
      if (trail === 0x7f || lead === 0x88 && trail < 0x9f || lead === 0xea && trail > 0xa4) continue;
      bytes.push(lead, trail);
    }
  }
  jis = new Set(new TextDecoder("shift_jis").decode(Uint8Array.from(bytes)));
  // Standard Shift-JIS uses different code points for these symbols.
  for (const char of "～∥－￠￡￢�") jis.delete(char);
  for (const char of "〜‖−¢£¬") jis.add(char);
  return jis;
}

function suspect(text: string) {
  if (/[一-龯ぁ-ヿ] +[一-龯ぁ-ヿ]/u.test(text)) return true;
  for (const char of text) {
    if (/[\x00-\x7f¥‾｡-ﾟ]/u.test(char) || shiftJisCharacters().has(char)) continue;
    return /[\u3400-\u9fff]/u.test(char);
  }
  return false;
}

function plan(lines: GameOcrLine[]) {
  const boxes = lines.map(({ text, x0, x1, y0, y1 }, index) => {
    const label = text.trim(), x = nearest(x0), y = nearest(y0);
    const width = nearest(x1) - x, height = nearest(y1) - y, length = [...label].length;
    return { index, label, x, y, width, height, length, japanese: /^[一-龯ぁ-ヿ]+$/u.test(label) };
  });
  const words = boxes.filter(b => b.japanese && b.length >= 2 && b.length <= 12 && b.width >= b.height);
  const picks = [];
  for (const box of boxes) {
    const { label, width, height, length, japanese } = box;
    if (length < 2 || length > 18 || width < height || height < 5 || width < 12) continue;
    if (!suspect(label)) {
      if (!japanese) continue;
      const pitches = words.filter(b => Math.abs(b.height - height) <= height * .25)
        .map(b => b.width / b.length).sort((a, b) => a - b);
      const mid = pitches.length >> 1;
      if (pitches.length < 4 || width / length <= (pitches[mid] + pitches[(pitches.length - 1) >> 1]) / 2 * 1.13) continue;
    }
    picks.push(box);
    if (picks.length === 8) break;
  }
  return picks;
}

function corrected(before: string, left: string, right: string) {
  const text = left.trim().normalize("NFC");
  if (!text || text === before || text !== right.trim().normalize("NFC")) return before;
  const protectedText = (s: string) => s.replace(/[一-龯ぁ-ヿ ]/gu, "");
  if (protectedText(before) !== protectedText(text)) return before;
  const a = [...before], b = [...text];
  if (b.length > 18) return before;
  if (a.length === b.length) return b.filter((c, i) => a[i] !== c).length <= 2 ? text : before;
  if (b.length === a.length + 1) return b.some((_, i) => b.slice(0, i).concat(b.slice(i+1)).join("") === before) ? text : before;
  return before.replace(/ /g, "") === text ? text : before;
}

// Separable Lanczos-3 in grayscale. Canvas smoothing kernels vary by browser and zoom level.
function resize(gray: Uint8Array, width: number, height: number, target: number, vertical: boolean) {
  const size = vertical ? height : width, count = vertical ? width : height;
  if (size === target) return gray;
  const result = new Uint8Array(count * target);
  const scale = size / target, filter = Math.max(1, scale);
  const sinc = (x: number) => x === 0 ? 1 : Math.sin(x * Math.PI) / (x * Math.PI);
  for (let i = 0; i < target; i++) {
    const center = (i + .5) * scale;
    const first = Math.max(0, Math.floor(center - 3 * filter + .5));
    const end = Math.min(size, Math.floor(center + 3 * filter + .5));
    const weights: number[] = [];
    let sum = 0;
    for (let j = first; j < end; j++) {
      const x = (j + .5 - center) / filter, weight = sinc(x) * sinc(x / 3);
      weights.push(weight);
      sum += weight;
    }
    // Quantize each pass like the 8-bit reference resampler.
    const coeff = weights.map(w => Math.trunc(w / sum * (1 << 22) + Math.sign(w) * .5));
    for (let k = 0; k < count; k++) {
      let value = 1 << 21;
      for (let j = first; j < end; j++) value += gray[vertical ? j * width + k : k * width + j] * coeff[j - first];
      result[vertical ? i * width + k : k * target + i] = Math.min(255, Math.max(0, value >> 22));
    }
  }
  return result;
}

function percentile(hist: Uint32Array, rank: number) {
  let i = 0;
  while (i < 255 && rank >= hist[i]) rank -= hist[i++];
  return i;
}

function sheet(canvas: HTMLCanvasElement, picks: ReturnType<typeof plan>) {
  const source = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
  for (let i = 3; i < source.length; i += 4) if (source[i] !== 255) return;
  const output = document.createElement("canvas");
  output.width = 800;
  output.height = 108 * picks.length;
  const context = output.getContext("2d")!;
  context.fillStyle = "#898989";
  context.fillRect(0, 0, output.width, output.height);
  picks.forEach((box, row) => {
    const pad = Math.max(2, nearest(Math.min(box.width, box.height) * .2));
    const x = Math.max(0, box.x - pad), y = Math.max(0, box.y - pad);
    const w = Math.min(canvas.width, box.x + box.width + pad) - x;
    const h = Math.min(canvas.height, box.y + box.height + pad) - y;
    const scale = Math.min(6, 386 / w, 84 / h);
    const tw = Math.max(1, nearest(w * scale)), th = Math.max(1, nearest(h * scale));
    const gray = new Uint8Array(w * h), hist = new Uint32Array(256);
    const offset = (u: number, v: number) => ((y + v) * canvas.width + x + u) * 4;
    for (let i = 0; i < gray.length; i++) {
      const p = offset(i % w, Math.floor(i / w));
      gray[i] = (19595 * source[p] + 38470 * source[p + 1] + 7471 * source[p + 2] + 32768) >> 16;
      hist[gray[i]]++;
    }
    const cutoff = Math.floor(gray.length / 100);
    const low = percentile(hist, cutoff), high = percentile(hist, gray.length - 1 - cutoff);
    if (high > low) {
      const gain = 255 / (high - low);
      for (let i = 0; i < gray.length; i++) gray[i] = Math.min(255, Math.max(0, gray[i] * gain - low * gain));
    }
    const mono = resize(resize(gray, w, h, tw, false), tw, h, th, true);
    hist.fill(0);
    for (const value of mono) hist[value]++;
    const invert = percentile(hist, mono.length >> 1) + percentile(hist, (mono.length - 1) >> 1) < 256;
    const left = context.createImageData(tw, th), right = context.createImageData(tw, th);
    const sx = w / tw, sy = h / th;
    for (let j = 0, v = sy / 2; j < th; j++, v += sy) {
      for (let i = 0, u = sx / 2; i < tw; i++, u += sx) {
        const p = offset(Math.floor(u), Math.floor(v)), q = (j * tw + i) * 4;
        left.data[q] = source[p]; left.data[q + 1] = source[p + 1]; left.data[q + 2] = source[p + 2];
        const value = mono[q / 4];
        right.data[q] = right.data[q + 1] = right.data[q + 2] = invert ? 255 - value : value;
        left.data[q + 3] = right.data[q + 3] = 255;
      }
    }
    const dx = (400 - tw) >> 1, dy = 108 * row + ((108 - th) >> 1);
    context.putImageData(left, dx, dy);
    context.putImageData(right, dx + 400, dy);
  });
  return output.toDataURL("image/png");
}

export function prepareGameImageReread<T extends GameOcrLine>(lines: T[], canvas: HTMLCanvasElement) {
  const picks = plan(lines);
  if (!picks.length) return;
  const image = sheet(canvas, picks);
  if (!image) return;
  const prompt = "画像には横に二つずつ、縦に" + picks.length + "行の日本語ゲーム画面の切り抜きがあります。" +
    "上から順に各行の左と右の文字をそれぞれ忠実に転記し、left と right の JSON 配列で返す。" +
    "翻訳・補完・異体字への変更は禁止。見えない場合は空文字列。";
  function apply(result: unknown) {
    if (!Array.isArray(result) || result.length !== picks.length ||
      !result.every(pair => pair && typeof pair.left === "string" && typeof pair.right === "string" && Object.keys(pair).length === 2))
      throw new Error("局部复读返回的行数或左右文字格式不符");
    const updated = lines.slice();
    picks.forEach(({ index }, i) => {
      const line = lines[index], text = corrected(line.text, result[i].left, result[i].right);
      if (text !== line.text) updated[index] = { ...line, text };
    });
    return updated;
  }
  return { image, prompt, count: picks.length, apply };
}
