import type { GameOcrLine } from "./imageTextRules";

type Band = { start: number; end: number };

function bands(from: number, to: number, hasInk: (n: number) => boolean, gap = 0) {
  const result: Band[] = [];
  for (let i = from; i < to; i++) {
    if (!hasInk(i)) continue;
    const last = result.at(-1);
    if (last && i - last.end <= gap) last.end = i + 1;
    else result.push({ start: i, end: i + 1 });
  }
  return result;
}

// Refine a model label only when a distinct, opaque, flat panel surrounds its ink.
// The input text, confidence and image pixels are never modified.
function fit(line: GameOcrLine, image: ImageData) {
  const { width, height, data } = image;
  const l = Math.round(line.x0), r = Math.round(line.x1), t = Math.round(line.y0), b = Math.round(line.y1);
  const w = r - l, h = b - t;
  if (w < h || h < 10 || h > 70 || w > 512 || l < 0 || t < 0 || r > width || b > height ||
      /[\r\n]/.test(line.text)) return;
  const index = (x: number, y: number) => 4 * (y * width + x);
  const colors = new Map<number, number>();
  let samples = 0, most = 0, bg = 0;
  for (let y = t; y < b; y += Math.floor(h / 8)) {
    for (let x = l; x < r; x += Math.max(1, Math.floor(w / 12))) {
      const i = index(x, y);
      if (data[i + 3] !== 255) return;
      const rgb = data[i] * 65536 + data[i + 1] * 256 + data[i + 2];
      const count = (colors.get(rgb) ?? 0) + 1;
      colors.set(rgb, count);
      samples++;
      if (count > most) { most = count; bg = i; }
    }
  }
  if (most < samples * .55) return;
  const delta = (i: number) => Math.max(Math.abs(data[i] - data[bg]), Math.abs(data[i + 1] - data[bg + 1]),
    Math.abs(data[i + 2] - data[bg + 2]), 255 - data[i + 3]);
  const row = (left: number, right: number) => (y: number) => {
    for (let x = left; x < right; x++) if (delta(index(x, y)) > 3) return true;
    return false;
  };
  const column = (top: number, bottom: number) => (x: number) => {
    for (let y = top; y < bottom; y++) if (delta(index(x, y)) > 3) return true;
    return false;
  };
  // Find the row through the middle of the prediction, ignoring vertical panel dividers.
  const cx = (l + r) / 2, cy = (t + b) / 2, inset = Math.floor(w / 5);
  const top = Math.max(0, t - Math.floor(h / 2)), bottom = Math.min(height, b + Math.floor(h / 2));
  const rows = bands(top, bottom, row(l + inset, r - inset)).filter(a =>
    a.end - a.start >= Math.max(5, h * .2) && a.start > top && a.end < bottom &&
    a.start - .15 * h <= cy && cy <= a.end + .15 * h);
  if (rows.length !== 1) return;
  const span = rows[0], pad = Math.round(Math.min(w * .45, h));
  const left = Math.max(0, l - pad), right = Math.min(width, r + pad);
  const word = bands(left, right, column(span.start, span.end), Math.round(.7 * (span.end - span.start)))
    .find(a => a.start <= cx && cx < a.end);
  if (!word || word.start === left || word.end === right) return;
  const { start: x0, end: x1 } = word;
  const exact = bands(top, bottom, row(x0, x1), 1).filter(a => a.end > span.start && a.start < span.end);
  if (exact.length !== 1) return;
  const { start: y0, end: y1 } = exact[0];
  const dx = x1 - x0, dy = y1 - y0, area = dx * dy;
  const overlap = (Math.min(x1, r) - Math.max(x0, l)) * (Math.min(y1, b) - Math.max(y0, t));
  if (dx < Math.max(7, w * .14) || dx > w * 1.55 || dy > h * 1.5 || area > w * h * .78 ||
      overlap < area * .7 || y0 === top || y1 === bottom) return;
  let ink = 0, contrast = 0;
  for (let y = y0 - 1; y <= y1; y++) {
    for (let x = x0 - 1; x <= x1; x++) {
      const i = index(x, y);
      if (data[i + 3] !== 255) return;
      const diff = delta(i);
      if (diff <= 3) continue;
      if (x < x0 || x === x1 || y < y0 || y === y1) return;
      ink++;
      contrast = Math.max(contrast, diff);
    }
  }
  if (contrast < 50 || ink <= area * .06 || ink >= area * .75) return;
  return { x0, y0, x1, y1 };
}

export function tightenGameLabels<T extends GameOcrLine>(lines: T[], image: ImageData): T[] {
  return lines.map(line => {
    const box = fit(line, image);
    if (!box || lines.some(other => other !== line && box.x0 < other.x1 && box.x1 > other.x0 &&
        box.y0 < other.y1 && box.y1 > other.y0)) return line;
    return { ...line, ...box };
  });
}
