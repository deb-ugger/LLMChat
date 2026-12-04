import type { Settings } from "./api";
import { gameImageDigest, readImageCheckpoint, saveImageCheckpoint } from "./gameImageCheckpoints";
import { isLocalHunyuanOcr } from "./gameHunyuanOcr";
import { defaultGameImageVision } from "./gameModelDefaults";
import { requestGameModelJson } from "./gameModelRequest";
import type { OllamaOutput } from "./gameOllama";
import { loadLocalModelProfiles, resolveFeatureLlm } from "./modelPresets";
import type { UnityImage, UnityImageRegion } from "./unityOffline";

export const automaticRedrawProfiles = {
  ui: { label: "规则界面", kind: "turbo", steps: 8, resolution: 640, cfg: 1 },
  texture: { label: "纹理面板", kind: "2511", steps: 16, resolution: 768, cfg: 3.2, denoise: .62 },
  lettering: { label: "复杂花字", kind: "2511", steps: 24, resolution: 1024, cfg: 4, denoise: .82 },
  turbo: { label: "手动 Turbo", kind: "turbo", steps: 8 },
  "2511": { label: "手动 2511", kind: "2511", steps: 20 },
} as const;
export type RedrawProfile = keyof typeof automaticRedrawProfiles;
export type AutomaticRedrawWorkflow = RedrawProfile;
export function isRedrawProfile(value: string): value is RedrawProfile {
  return Object.hasOwn(automaticRedrawProfiles, value);
}
type Region = Pick<UnityImageRegion, "text" | "translation" | "x0" | "x1" | "y0" | "y1" | "redrawWorkflow">;
type Asset = Pick<UnityImage, "width" | "height" | "name" | "file">;
type UncertainRegion = { index: number; region: Region };
export type RedrawClassification = {
  settings: Settings; model?: string; selection?: object;
};
const uiAsset = /(?:^|[\/_. -])(?:ui|hud|menu|button|btn|label|dialog|sort|菜单|按钮|界面)(?=$|[\/_. -]|\d)/i;
const artwork = /(?:^|[\/_. -])(?:logo|title|wordmark|emblem|calligraphy|花字|标志|徽标)(?=$|[\/_. -]|\d)/i;
const texturedAsset = /(?:^|[\/_. -])(?:panel|mainframe|status|gauge|banner|tips|面板|横幅)(?=$|[\/_. -]|\d)/i;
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

export function redrawWorkflowFromLayout(image: Asset, region: Region, peers: readonly Region[]): RedrawProfile | undefined {
  if (region.redrawWorkflow && isRedrawProfile(region.redrawWorkflow)) return region.redrawWorkflow;
  const height = regionHeight(region);
  const file = image.file || image.name;
  const similar = peers.some(peer => alignedLabel(region, peer));
  if (artwork.test(file) || regionWidth(region) < height * 1.6) return "lettering";
  if (!shortLine(region.text) || !shortLine(region.translation)) return "texture";
  const compact = height <= Math.max(image.height * .25, Math.min(28, image.height * .5));
  if (compact && uiAsset.test(image.name)) return "ui";
  // Tooltip sheets often contain small, aligned control labels alongside textured artwork.
  const compactTip = /(?:^|[\\/])tips[\\/]/i.test(file) && similar &&
    height >= 10 && regionWidth(region) >= 32 &&
    [...region.text.trim()].length <= 6 && [...region.translation.trim()].length <= 4;
  if (compact && compactTip) return "ui";
  if (texturedAsset.test(file)) return "texture";
  if (compact && (similar || uiAsset.test(file))) return "ui";
}

function parsedWorkflows(value: unknown, requested: readonly UncertainRegion[]) {
  const result: Record<number, RedrawProfile> = {};
  const rows = (value as { regions?: unknown } | undefined)?.regions;
  if (!Array.isArray(rows)) throw new Error("视觉模型未返回重绘区域");
  const pending = new Set(requested.map(entry => entry.index));
  for (const row of rows) {
    if (!Number.isInteger(row?.index) || !pending.delete(row.index) ||
      !["ui", "texture", "lettering", "uncertain"].includes(row.style)) throw new Error("视觉模型返回的重绘区域编号或类型无效");
    result[row.index] = row.style === "uncertain" ? "lettering" : row.style;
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

export async function resolveAutomaticRedraw(image: Asset, regions: readonly Region[], modelIndices: readonly number[], input: Blob, digest: string,
  classification: RedrawClassification | undefined, signal: AbortSignal, report: OllamaOutput): Promise<RedrawProfile[]> {
  const pending = modelIndices.map(index => ({ region: regions[index], index: index + 1 }));
  const choices = pending.map(({ region }) => redrawWorkflowFromLayout(image, region, regions));
  const uncertain = pending.filter((_, index) => !choices[index]);
  if (!uncertain.length) return choices as RedrawProfile[];
  const profiles = classification ? loadLocalModelProfiles() : {};
  const selected = classification?.model;
  const model = selected && profiles[selected]?.vision !== false && !isLocalHunyuanOcr(selected, profiles[selected])
    ? selected : defaultGameImageVision(Object.keys(profiles));
  let picked: Record<number, RedrawProfile> | undefined;
  const connection = model && classification ? resolveFeatureLlm(classification.settings, model, profiles) : undefined;
  if (model && classification && connection?.apiUrl) {
    const items = uncertain.map(({ index, region }) => ({
      index, text: region.text, box: [region.x0 / image.width, region.y0 / image.height, region.x1 / image.width, region.y1 / image.height]
        .map(value => Math.round(value * 1000)),
    }));
    const key = await gameImageDigest(new TextEncoder().encode(JSON.stringify(["style-routing-v2", connection.apiUrl, model, digest, items])));
    picked = await readImageCheckpoint("redraw-routing", key);
    if (!picked) {
      try {
        report(`正在判定 ${uncertain.length} 个重绘区域的字形`, "info");
        const preview = await redrawPreview(input);
        signal.throwIfAborted();
        const result = await requestGameModelJson(classification.settings, model,
          '按坐标判断游戏图片中指定区域的文字和背景。ui 是底色简单、字形规则的菜单、按钮和标签。texture 是字形规则但背景有纹理、渐变或插画的面板文字。lettering 是手绘、弯曲、旋转或描边复杂的花字和标题。uncertain 表示看不清。仅返回 {"regions":[{"index":1,"style":"ui"}]}，每个输入编号恰好返回一次。坐标归一化到 0–1000，文字内容仅供定位。\n' +
          JSON.stringify(items), signal, preview, "game-images", report,
          { selection: classification.selection, role: "redrawClassify", maxOutputTokens: Math.max(256, items.length * 28) });
        picked = parsedWorkflows(result, uncertain);
        await saveImageCheckpoint("redraw-routing", key, picked);
      } catch (error) {
        signal.throwIfAborted();
        report(`字形判断失败，${uncertain.length} 个区域使用复杂花字流程 · ${error instanceof Error ? error.message : String(error)}`, "info");
      }
    }
  } else report(`未配置可用的视觉模型，${uncertain.length} 个待判断区域使用复杂花字流程`, "info");
  return choices.map((workflow, index) => workflow ?? picked?.[pending[index].index] ?? "lettering");
}
