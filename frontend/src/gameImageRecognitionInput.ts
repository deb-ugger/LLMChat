import type { PaddleOcrLine } from "./ocr/paddleOcr";

type Crop = { left: number; top: number; width: number; height: number };
const wholeImageSide = 1600;
const compactSide = 1024;
export type GameOcrInputBudget = "original" | "adaptive";
export const gameOcrInputBudgetLabels: Record<GameOcrInputBudget, string> = { original: "原始", adaptive: "自适应" };

export function normalizeGameOcrInputBudget(value: unknown): GameOcrInputBudget {
  return value === "adaptive" ? "adaptive" : "original";
}

export function gameOcrAlphaContent(pixels: Uint8ClampedArray, width: number, height: number) {
  const total = width * height;
  let left = width, top = height, right = 0, bottom = 0, visible = 0, brightness = 0, weight = 0;
  for (let index = 0; index < total; index++) {
    const offset = index * 4, alpha = pixels[offset + 3];
    if (alpha < 12) continue;
    if (++visible > total * .3) return undefined;
    const x = index % width, y = Math.floor(index / width);
    left = Math.min(left, x); top = Math.min(top, y);
    right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
    brightness += alpha * (.2126 * pixels[offset] + .7152 * pixels[offset + 1] + .0722 * pixels[offset + 2]);
    weight += alpha;
  }
  if (!visible || (right - left) * (bottom - top) > total * .7) return undefined;
  return { left, top, right, bottom, background: brightness / weight >= 110 ? "#222222" : "#f6f6f6" };
}

function sampleGameOcrImage(bitmap: ImageBitmap) {
  const sample = document.createElement("canvas");
  const scale = Math.min(1, 512 / Math.max(bitmap.width, bitmap.height));
  sample.width = Math.max(1, Math.round(bitmap.width * scale));
  sample.height = Math.max(1, Math.round(bitmap.height * scale));
  const analysis = sample.getContext("2d", { willReadFrequently: true })!;
  analysis.drawImage(bitmap, 0, 0, sample.width, sample.height);
  return analysis.getImageData(0, 0, sample.width, sample.height);
}

export function prepareGameOcrCrop(bitmap: ImageBitmap, sample = sampleGameOcrImage(bitmap)) {
  const content = gameOcrAlphaContent(sample.data, sample.width, sample.height);
  if (!content) return undefined;

  const scaleX = bitmap.width / sample.width, scaleY = bitmap.height / sample.height;
  const padding = Math.ceil(8 * Math.max(scaleX, scaleY));
  const left = Math.max(0, Math.floor(content.left * scaleX) - padding);
  const top = Math.max(0, Math.floor(content.top * scaleY) - padding);
  const right = Math.min(bitmap.width, Math.ceil(content.right * scaleX) + padding);
  const bottom = Math.min(bitmap.height, Math.ceil(content.bottom * scaleY) + padding);
  const crop: Crop = { left, top, width: right - left, height: bottom - top };
  const zoom = Math.min(3, wholeImageSide / Math.max(crop.width, crop.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(crop.width * zoom));
  canvas.height = Math.max(1, Math.round(crop.height * zoom));
  const context = canvas.getContext("2d", { alpha: false })!;
  context.fillStyle = content.background;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, crop.left, crop.top, crop.width, crop.height, 0, 0, canvas.width, canvas.height);
  return { canvas, crop };
}

export function prepareWholeGameOcrInput(bitmap: ImageBitmap, maxSide = wholeImageSide, maxScale = 1) {
  const canvas = document.createElement("canvas");
  const scale = Math.min(maxScale, maxSide / Math.max(bitmap.width, bitmap.height));
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d")!;
  if (scale > 1) context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return { canvas, crop: undefined };
}

function adaptiveGameOcrInput(bitmap: ImageBitmap, { data, width, height }: ImageData) {
  if (Math.max(bitmap.width, bitmap.height) <= compactSide) return;

  // Locate ink only on opaque, uniform backgrounds. Photos, textures and unknown layouts keep the locator.
  const rowBounds = Array.from({ length: height }, () => ({ left: width, right: 0 }));
  let left = width, top = height, right = 0, bottom = 0, ink = 0;
  for (let y = 0; y < height; y++) {
    const row = rowBounds[y];
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (data[i + 3] !== 255) return;
      if (Math.max(Math.abs(data[i] - data[0]), Math.abs(data[i + 1] - data[1]), Math.abs(data[i + 2] - data[2])) < 12) continue;
      if (x === 0 || x === width - 1 || y === 0 || y === height - 1) return;
      row.left = Math.min(row.left, x);
      row.right = x + 1;
      ink++;
    }
    if (row.left >= row.right) continue;
    left = Math.min(left, row.left);
    right = Math.max(right, row.right);
    top = Math.min(top, y);
    bottom = y + 1;
  }
  if (ink < 24 || ink > width * height * .3) return;

  const bands: { top: number; bottom: number; left: number; right: number }[] = [];
  for (let y = top; y < bottom; y++) {
    const row = rowBounds[y];
    if (row.left >= row.right) continue;
    const band = bands.at(-1);
    if (band && y <= band.bottom + 1) {
      band.bottom = y + 1;
      band.left = Math.min(band.left, row.left);
      band.right = Math.max(band.right, row.right);
    } else {
      bands.push({ ...row, top: y, bottom: y + 1 });
    }
  }
  const compactScale = compactSide / Math.max(width, height);
  if (bands.length <= 4 && ink <= width * height * .15 && bands.every(band => {
    const lineHeight = band.bottom - band.top;
    return lineHeight * compactScale >= 24 && lineHeight <= height * .18 && band.right - band.left >= 2 * lineHeight;
  })) {
    return { ...prepareWholeGameOcrInput(bitmap, compactSide), mode: "compact" as const, minimumLines: bands.length };
  }

  const scaleX = bitmap.width / width, scaleY = bitmap.height / height;
  const x0 = Math.max(0, Math.floor((left - 12) * scaleX));
  const y0 = Math.max(0, Math.floor((top - 12) * scaleY));
  const x1 = Math.min(bitmap.width, Math.ceil((right + 12) * scaleX));
  const y1 = Math.min(bitmap.height, Math.ceil((bottom + 12) * scaleY));
  const crop = { left: x0, top: y0, width: x1 - x0, height: y1 - y0 };
  if (crop.width * crop.height > bitmap.width * bitmap.height * .65) return;

  const zoom = Math.min(1.5, 2048 / Math.max(crop.width, crop.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(crop.width * zoom));
  canvas.height = Math.max(1, Math.round(crop.height * zoom));
  const context = canvas.getContext("2d")!;
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, crop.left, crop.top, crop.width, crop.height, 0, 0, canvas.width, canvas.height);
  return { canvas, crop, mode: "detail" as const, minimumLines: 1 };
}

export function prepareAdaptiveGameVisionOcrInput(bitmap: ImageBitmap) {
  const sample = sampleGameOcrImage(bitmap);
  return prepareGameOcrCrop(bitmap, sample) ?? adaptiveGameOcrInput(bitmap, sample);
}

export function mapGameOcrCrop<T extends Pick<PaddleOcrLine, "x0" | "y0" | "x1" | "y1">>(lines: T[], crop: Crop, width: number, height: number): T[] {
  const x = (value: number) => crop.left + Math.max(0, Math.min(width, value)) * crop.width / width;
  const y = (value: number) => crop.top + Math.max(0, Math.min(height, value)) * crop.height / height;
  return lines.map(line => ({ ...line, x0: x(line.x0), x1: x(line.x1), y0: y(line.y0), y1: y(line.y1) }))
    .filter(line => line.x1 > line.x0 && line.y1 > line.y0);
}

export function gameLetteringProof(bitmap: ImageBitmap, box: PaddleOcrLine, angle: number) {
  const x=Math.max(0,Math.floor(box.x0)-5), y=Math.max(0,Math.floor(box.y0)-5);
  const width=Math.min(bitmap.width,Math.ceil(box.x1)+5)-x, height=Math.min(bitmap.height,Math.ceil(box.y1)+5)-y;
  const scale=Math.min(4,590/Math.max(width,height));
  const crop=document.createElement("canvas");
  crop.width=Math.ceil(width*scale); crop.height=Math.ceil(height*scale);
  const ink=crop.getContext("2d")!;
  ink.imageSmoothingEnabled=false;
  ink.drawImage(bitmap,x,y,width,height,0,0,crop.width,crop.height);

  const radians=angle*Math.PI/180, cosine=Math.abs(Math.cos(radians)), sine=Math.abs(Math.sin(radians));
  const rotatedWidth=Math.ceil(crop.width*cosine+crop.height*sine);
  const rotatedHeight=Math.ceil(crop.height*cosine+crop.width*sine);
  const sheet=document.createElement("canvas");
  sheet.width=Math.max(crop.width,rotatedWidth)+16; sheet.height=2*crop.height+rotatedHeight+48;
  const ctx=sheet.getContext("2d")!;
  ctx.fillStyle="white"; ctx.fillRect(0,0,sheet.width,sheet.height);
  ctx.fillStyle="#e7e8ee"; ctx.fillRect(8,8,crop.width,crop.height);
  ctx.drawImage(crop,8,8);
  ctx.save();
  ctx.translate(8+rotatedWidth/2,20+crop.height+rotatedHeight/2);
  ctx.rotate(-radians);
  ctx.drawImage(crop,-crop.width/2,-crop.height/2);
  ctx.restore();
  ink.globalCompositeOperation="source-in";
  ink.fillStyle="#171717"; ink.fillRect(0,0,crop.width,crop.height);
  ctx.drawImage(crop,8,32+crop.height+rotatedHeight);
  return sheet.toDataURL("image/png");
}

export async function recognizeLocalGameImage<T extends PaddleOcrLine>(blob: Blob, recognize: (input: Blob) => Promise<T[]>, signal: AbortSignal) {
  signal.throwIfAborted();
  const bitmap = await createImageBitmap(blob);
  const enhanced = (() => {
    try { return prepareGameOcrCrop(bitmap); }
    finally { bitmap.close(); }
  })();
  signal.throwIfAborted();
  if (!enhanced) return recognize(blob);
  const { canvas, crop } = enhanced;
  const input = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error("无法生成识字用图片")), "image/png"));
  signal.throwIfAborted();
  const lines = await recognize(input);
  signal.throwIfAborted();
  return mapGameOcrCrop(lines, crop, canvas.width, canvas.height);
}
