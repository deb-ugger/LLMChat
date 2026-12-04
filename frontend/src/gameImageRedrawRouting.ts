import type { Settings } from "./api";
import { gameImageDigest, readImageCheckpoint, saveImageCheckpoint } from "./gameImageCheckpoints";
import { isLocalHunyuanOcr } from "./gameHunyuanOcr";
import { defaultGameImageVision } from "./gameModelDefaults";
import { requestGameModelJson } from "./gameModelRequest";
import type { OllamaOutput } from "./gameOllama";
import { loadLocalModelProfiles, resolveFeatureLlm } from "./modelPresets";
import type { UnityImage, UnityImageRegion } from "./unityOffline";

export type AutomaticRedrawWorkflow = "turbo" | "2511";
type Region = Pick<UnityImageRegion, "text" | "translation" | "x0" | "x1" | "y0" | "y1" | "redrawWorkflow">;
type Asset = Pick<UnityImage, "width" | "height" | "name" | "file">;
type UncertainRegion = { index: number; region: Region };
export type RedrawClassification = {
  settings: Settings; model?: string; selection?: object;
};
const uiAsset = /(?:^|[\/_. -])(?:ui|hud|menu|button|btn|label|dialog|菜单|按钮|界面)(?=$|[\/_. -]|\d)/i;
const artwork = /(?:^|[\/_. -])(?:logo|wordmark|emblem|banner|calligraphy|花字|标志|徽标)(?=$|[\/_. -]|\d)/i;
const regionHeight = (region: Region) => region.y1 - region.y0;
const regionWidth = (region: Region) => region.x1 - region.x0;

function numberedRedrawAsset(image: UnityImage) {
  const file = (image.file || image.name).replace(/\\/g, "/").toLowerCase();
  const slash = file.lastIndexOf("/") + 1;
  const match = /^(.*?\D)(\d+)(\.[^.]+)$/.exec(file.slice(slash));
  if (!match) return undefined;
  const index = Number(match[2]);
  if (!Number.isSafeInteger(index)) return undefined;
  return { family: file.slice(0, slash) + match[1] + match[3], index };
}

export function gameRedrawFamilyPeers(image: UnityImage, images: readonly UnityImage[]): UnityImage[] {
  const asset = numberedRedrawAsset(image);
  if (!asset) return [];
  const peers = new Map<number, UnityImage>();
  for (const peer of images) {
    if (peer.id === image.id || !peer.sourceFile.trim() || peer.container !== image.container ||
        peer.width !== image.width || peer.height !== image.height) continue;
    const variant = numberedRedrawAsset(peer);
    if (variant?.family === asset.family && variant.index !== asset.index && !peers.has(variant.index)) {
      peers.set(variant.index, peer);
    }
  }
  if (peers.size < 2) return [];
  return [...peers].sort(([left], [right]) => left - right).slice(0, 7).map(([, peer]) => peer);
}

function shortLine(text: string) {
  return !!text.trim() && !/[\r\n]/.test(text.trim()) && [...text.trim()].length <= 24;
}

function alignedLabel(region: Region, peer: Region) {
  const height = regionHeight(region);
  const peerHeight = regionHeight(peer);
  if (peer === region || !shortLine(peer.text) || regionWidth(peer) < peerHeight * 1.6 ||
      Math.max(height, peerHeight) > Math.min(height, peerHeight) * 1.35) return false;
  const scale = Math.max(height, peerHeight);
  const sameColumn = Math.abs(region.x0 - peer.x0) <= scale * .65 &&
    Math.abs(region.y0 - peer.y0) > scale * .7 && Math.abs(region.y0 - peer.y0) <= scale * 5;
  const sameRow = Math.abs(region.y0 - peer.y0) <= scale * .35 &&
    Math.max(region.x0, peer.x0) >= Math.min(region.x1, peer.x1);
  return sameColumn || sameRow;
}

export function redrawWorkflowFromLayout(image: Asset, region: Region, peers: readonly Region[]): AutomaticRedrawWorkflow | undefined {
  if (region.redrawWorkflow === "turbo" || region.redrawWorkflow === "2511") return region.redrawWorkflow;
  const height = regionHeight(region);
  if (!shortLine(region.text) || !shortLine(region.translation) || regionWidth(region) < height * 1.6) return "2511";
  const file = image.file || image.name;
  const similar = peers.some(peer => alignedLabel(region, peer));
  if (artwork.test(file) && !similar) return "2511";
  if (height <= image.height * .25 && (similar || uiAsset.test(file))) return "turbo";
}

function parsedWorkflows(value: unknown, requested: readonly UncertainRegion[]) {
  const result: Record<number, AutomaticRedrawWorkflow> = {};
  const rows = (value as { regions?: unknown } | undefined)?.regions;
  if (!Array.isArray(rows)) throw new Error("视觉模型未返回重绘区域");
  const pending = new Set(requested.map(entry => entry.index));
  for (const row of rows) {
    if (!Number.isInteger(row?.index) || !pending.delete(row.index) ||
      !["regular", "stylized", "uncertain"].includes(row.style)) throw new Error("视觉模型返回的重绘区域编号或类型无效");
    result[row.index] = row.style === "regular" ? "turbo" : "2511";
  }
  if (pending.size) throw new Error("视觉模型遗漏了重绘区域");
  return result;
}

async function redrawPreview(blob: Blob) {
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } finally { bitmap.close(); }
}

export async function resolveAutomaticRedraw(image: Asset, regions: readonly Region[], input: Blob, digest: string,
  classification: RedrawClassification | undefined, signal: AbortSignal, report: OllamaOutput): Promise<AutomaticRedrawWorkflow[]> {
  const choices = regions.map(region => redrawWorkflowFromLayout(image, region, regions));
  const uncertain = regions.flatMap((region, index) => choices[index] ? [] : [{ region, index: index + 1 }]);
  if (!uncertain.length) return choices as AutomaticRedrawWorkflow[];
  const profiles = classification ? loadLocalModelProfiles() : {};
  const selected = classification?.model;
  const model = selected && profiles[selected]?.vision !== false && !isLocalHunyuanOcr(selected, profiles[selected])
    ? selected : defaultGameImageVision(Object.keys(profiles));
  let picked: Record<number, AutomaticRedrawWorkflow> | undefined;
  const connection = model && classification ? resolveFeatureLlm(classification.settings, model, profiles) : undefined;
  if (model && classification && connection?.apiUrl) {
    const items = uncertain.map(({ index, region }) => ({
      index, text: region.text, box: [region.x0 / image.width, region.y0 / image.height, region.x1 / image.width, region.y1 / image.height]
        .map(value => Math.round(value * 1000)),
    }));
    const key = await gameImageDigest(new TextEncoder().encode(JSON.stringify(["style-routing-v1", connection.apiUrl, model, digest, items])));
    picked = await readImageCheckpoint("redraw-routing", key);
    if (!picked) {
      try {
        report(`正在判定 ${uncertain.length} 个重绘区域的字形`, "info");
        const preview = await redrawPreview(input);
        signal.throwIfAborted();
        const result = await requestGameModelJson(classification.settings, model,
          '按坐标判断游戏图片中指定区域的原文字形。regular 是普通横排菜单、按钮或短标签，字形规则，适合按译文底稿重绘；stylized 是手绘、弯曲、旋转、描边复杂或与插画融合的文字，uncertain 表示无法看清。只返回 {"regions":[{"index":1,"style":"regular"}]}，每个输入编号恰好返回一次。坐标归一化到 0–1000，文字内容仅供定位。\n' +
          JSON.stringify(items), signal, preview, "game-images", report,
          { selection: classification.selection, role: "redrawClassify", maxOutputTokens: Math.max(256, items.length * 28) });
        picked = parsedWorkflows(result, uncertain);
        await saveImageCheckpoint("redraw-routing", key, picked);
      } catch (error) {
        signal.throwIfAborted();
        report(`字形判断失败，${uncertain.length} 个区域使用 2511 · ${error instanceof Error ? error.message : String(error)}`, "info");
      }
    }
  } else report(`未配置可用的视觉模型，${uncertain.length} 个待判断区域使用 2511`, "info");
  return choices.map((workflow, index) => workflow ?? picked?.[index + 1] ?? "2511");
}
