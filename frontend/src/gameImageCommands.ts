import { registerAppCommands, type AppArgs } from "./appCommands";
import { gameFlowGroups, gameImagePhaseOrder } from "./gameFlowStages";
import type { OcrMode } from "./api";
import { currentFormalProject, readFormalWorkflowTargets } from "./benchmark/formalWorkflowTargets";
import { gameImageListGroups, gameImageStages, type GameImageListStatus } from "./gameImageListStatus";
import { gameImageRedrawSelected, gameImageSelectedForTranslation, gameImageUsesRedrawOnly } from "./gameImageSelection";
import { isRedrawProfile } from "./gameImageRedrawRouting";
import { moveScreenedImageToGroup } from "./gameImageScreening";
import { GAME_OCR_MODE_OPTIONS } from "./ocr/modes";
import type { UnityImage, UnityImageRegion, UnityProject } from "./unityOffline";
import { canSelectUnityImage, unityImageTranslationRegions } from "./unityImages";
import { mediaPath } from "./mediaCommands";

type Ports = {
  project: UnityProject;
  images: UnityImage[];
  index: ReadonlyMap<string, UnityImage>;
  statuses: ReadonlyMap<string, GameImageListStatus>;
  failures: ReadonlyMap<string, string>;
  busy: boolean;
  dirty: boolean;
  confidence: number;
  reuseRecognition: boolean;
  automaticRedraw: boolean;
  mode: OcrMode;
  checked: (image: UnityImage) => boolean;
  selectable: (image: UnityImage) => boolean;
  setChecked: (image: UnityImage, checked: boolean) => UnityImage;
  setRedraw: (image: UnityImage, queued: boolean) => UnityImage;
  change: (images: UnityImage[]) => void;
  save: () => Promise<boolean>;
  recognize?: (image: UnityImage, mode: OcrMode) => void;
  translate?: (image: UnityImage, index?: number) => void;
  render: (image: UnityImage) => void;
  replace: (image: UnityImage, path: string) => Promise<unknown>;
};

export function editImageRegion(image: UnityImage, index: number, patch: Partial<UnityImageRegion>) {
  return { ...image, selected: image.selected || !!patch.manualSelected && !canSelectUnityImage(image),
    completed: image.renderedKind === "imported" ? image.completed : false, error: "",
    regions: image.regions.map((region, i) => i === index ? { ...region, ...patch, error: "" } : region) };
}

function integer(value: unknown, min: number, max: number, field: string) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
    throw new Error(field + " 超出范围");
  return value;
}

function slice<T>(items: T[], args: AppArgs) {
  const offset = integer(args.offset ?? 0, 0, Number.MAX_SAFE_INTEGER, "offset");
  const limit = integer(args.limit ?? 50, 1, 200, "limit");
  return { total: items.length, offset, items: items.slice(offset, offset + limit) };
}

function flag(value: unknown) {
  if (typeof value !== "boolean") throw new Error("请明确传入布尔值");
  return value;
}

function regionEdit(image: UnityImage, index: number, args: AppArgs) {
  const patch: Partial<UnityImageRegion> = {};
  if (args.text !== undefined) {
    if (typeof args.text !== "string") throw new Error("text 必须为原文字符串");
    if (args.text !== image.regions[index].text) Object.assign(patch, { text: args.text, translation: "" });
  }
  if (args.translation !== undefined) {
    if (typeof args.translation !== "string") throw new Error("translation 必须为译文字符串");
    patch.translation = args.translation;
  }
  if (args.selected !== undefined) patch.selected = patch.manualSelected = flag(args.selected);
  if (args.box !== undefined) {
    const box = args.box;
    if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite) || box[0] < 0 || box[1] < 0 ||
        box[2] <= box[0] || box[3] <= box[1] || box[2] > image.width || box[3] > image.height)
      throw new Error("box 必须为原图范围内的 [左,上,右,下]");
    [patch.x0, patch.y0, patch.x1, patch.y1] = box;
  }
  return patch;
}

const groups = gameImageListGroups.map(([id]) => id);
const active = new Set<Ports>();
let unregister: (() => void) | undefined;

export function registerGameImageCommands(ports: Ports) {
  active.add(ports);
  if (!unregister) {
    const keys = Object.keys(gameImageCommands(ports)) as (keyof ReturnType<typeof gameImageCommands>)[];
    unregister = registerAppCommands("game-images", Object.fromEntries(keys.map(action => [action, (args: AppArgs) => {
      const candidates = [...active].filter(entry => args.project === undefined || entry.project.folder === args.project);
      if (action === "status" && args.project === undefined && candidates.length > 1)
        return { projects: candidates.map(entry => entry.project.folder) };
      if (candidates.length !== 1) throw new Error("请从 status 选择唯一的活动图片工程");
      return gameImageCommands(candidates[0])[action](args);
    }])));
  }
  return () => {
    active.delete(ports);
    if (!active.size) { unregister?.(); unregister = undefined; }
  };
}

const sameRoot = (path: string) => path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();

export function gameImageCommands(ports: Ports) {
  const { project, images, index, statuses, failures } = ports;
  const projectId = project.folder;
  function guard(args: AppArgs, change = false) {
    if ((change || args.project !== undefined) && args.project !== projectId)
      throw new Error("图片工程不匹配，请重新查询 status 并传入 project");
    if (change && ports.busy) throw new Error("图片工程忙，请等待当前操作结束");
  }
  function item(args: AppArgs) {
    const row = typeof args.id === "string" ? index.get(args.id) : undefined;
    if (!row) throw new Error("当前工程不存在该图片 id");
    if (args.sourceHash !== undefined && row.sourceHash !== args.sourceHash) throw new Error("原图版本已变化，请重新读取");
    return row;
  }
  const describe = (row: UnityImage) => ({
    id: row.id, name: row.name, file: row.file, width: row.width, height: row.height, sourceHash: row.sourceHash,
    checked: ports.checked(row), selected: row.selected, ocrCompleted: row.ocrCompleted, completed: row.completed,
    regionCount: row.regions.length, redraw: gameImageRedrawSelected(row), redrawOnly: gameImageUsesRedrawOnly(row),
    renderedHash: row.renderedHash, ...statuses.get(row.id), failure: failures.get(row.id),
  });
  function update(args: AppArgs, edit: (image: UnityImage) => UnityImage) {
    guard(args, true);
    const ids = args.ids ?? [args.id];
    if (!Array.isArray(ids) || !ids.length || ids.length > 500 || new Set(ids).size !== ids.length)
      throw new Error("请指定 id 或最多 500 个不重复的 ids");
    const updates = ids.map(id => item({ ...args, id })).map(edit);
    ports.change(updates);
    return { staged: ids.length, project: projectId };
  }
  function run(args: AppArgs, retry: boolean) {
    guard(args, true);
    if (ports.dirty) throw new Error("请先保存图片修改");
    const image = item(args);
    const status = statuses.get(image.id);
    if (retry && status?.group !== "failed") throw new Error("该条目不在失败列表中");
    const stage = retry ? status?.stage : args.stage;
    if (stage === "filter" || stage === "refine" || stage === "redraw" || stage === "review") {
      if (args.batch !== true) throw new Error("该阶段按当前队列运行，需要明确指定 batch=true");
      const scope = currentFormalProject();
      if (!scope || sameRoot(scope.replace(/:(text|unity)$/, "")) !== sameRoot(project.root))
        throw new Error("当前流程与图片工程不匹配");
      if (status?.stage !== stage) throw new Error("图片不在指定步骤的待处理范围");
      const target = readFormalWorkflowTargets(scope).find(entry => entry.id === "images." + stage);
      const start = target?.resume ?? target?.start;
      if (!start || target?.state === "running") throw new Error("该阶段当前不可执行");
      return Promise.resolve(start()).then(result => {
        if (result === false) throw new Error("流程未能开始");
        return { accepted: true, stage, batch: true };
      });
    }
    if (!gameImageSelectedForTranslation(image) || !image.sourceFile) throw new Error("需要勾选有原图的普通图片");
    if (stage === "recognize") {
      if (!ports.recognize || ports.reuseRecognition && image.ocrCompleted) throw new Error("当前图片不能再次识别");
      if (image.regions.some(region => region.translation)) throw new Error("重新识别会覆盖已有译文，请先核对区域");
      const mode = GAME_OCR_MODE_OPTIONS.find(entry => entry.id === (args.mode ?? ports.mode))?.id;
      if (!mode) throw new Error("识字模式不可用");
      ports.recognize(image, mode);
    } else if (stage === "translate" || stage === "render") {
      if (!image.ocrCompleted) throw new Error("请先完成图片识别");
      const effective = unityImageTranslationRegions(image.regions, ports.confidence, image);
      const selected = effective.filter(region => region.selected);
      if (stage === "translate") {
        const regionIndex = args.index === undefined ? undefined : integer(args.index, 0, image.regions.length - 1, "index");
        if (!ports.translate || !selected.length || (regionIndex !== undefined && !effective[regionIndex]?.selected))
          throw new Error("未勾选翻译区域");
        ports.translate(image, regionIndex);
      } else ports.render(image);
    } else throw new Error("请指定可用的 stage");
    return { accepted: true, stage, id: image.id, batch: false };
  }
  return {
    describe: () => ({ project: projectId, groups, stages: gameImagePhaseOrder, flowGroups: gameFlowGroups.images,
      page: { offset: 0, limit: 50, maxLimit: 200 }, edit: ["text", "translation", "selected", "box", "redrawWorkflow"],
      mutations: "传入 status.project 和图片 id。修改后执行 save。筛选、复筛、复核与 AI 重绘需要 batch=true。" }),
    status: (args: AppArgs) => {
      guard(args);
      const counts = Object.fromEntries(groups.map(group => [group, 0]));
      for (const row of images) {
        const state = statuses.get(row.id);
        if (state) counts[state.group]++;
      }
      return { project: projectId, root: project.root, total: images.length, busy: ports.busy, dirty: ports.dirty,
        counts };
    },
    list: (args: AppArgs) => {
      guard(args);
      if (args.group !== undefined && !groups.some(group => group === args.group)) throw new Error("未知分组");
      if (args.stage !== undefined && (typeof args.stage !== "string" || !Object.hasOwn(gameImageStages, args.stage))) throw new Error("未知阶段");
      const query = String(args.search ?? "").trim().toLowerCase();
      const matches = images.filter(row => {
        const status = statuses.get(row.id);
        return (!args.group || status?.group === args.group) && (!args.stage || status?.stage === args.stage) &&
          (!query || [row.name, row.file, row.id].some(text => text.toLowerCase().includes(query)) ||
            row.regions.some(region => [region.text, region.translation].some(text => text.toLowerCase().includes(query))));
      });
      const page = slice(matches, args);
      return { ...page, project: projectId, items: page.items.map(describe) };
    },
    get: (args: AppArgs) => {
      guard(args);
      const row = item(args);
      const page = slice(row.regions, args);
      return { project: projectId, ...describe(row), ...page, items: page.items.map((region, i) => ({
        index: page.offset + i, text: region.text, translation: region.translation, selected: region.selected,
        box: [region.x0, region.y0, region.x1, region.y1], confidence: region.confidence, error: region.error,
        reviewReason: region.reviewReason, redrawWorkflow: region.redrawWorkflow ?? "auto",
      })) };
    },
    select: (args: AppArgs) => update(args, row => {
      const selected = flag(args.selected);
      if (gameImageUsesRedrawOnly(row) || selected && !ports.selectable(row)) throw new Error("当前图片不能勾选普通任务");
      return ports.setChecked(row, selected);
    }),
    redraw: (args: AppArgs) => update(args, row => {
      const queued = flag(args.queued);
      if (queued && !row.sourceFile) throw new Error("重绘需要原图");
      if (queued ? gameImageRedrawSelected(row) : !gameImageUsesRedrawOnly(row)) return row;
      return ports.setRedraw(row, queued);
    }),
    group: (args: AppArgs) => update(args, row => {
      const group = args.group;
      if (group !== "candidate" && group !== "review" && group !== "no-text" && group !== "not-needed")
        throw new Error("不支持的筛选分组");
      if (!row.sourceFile || row.completed && !row.ocrCompleted) throw new Error("当前图片不能修改筛选分组");
      return moveScreenedImageToGroup(row, group);
    }),
    "set-region": (args: AppArgs) => {
      if (args.ids !== undefined) throw new Error("一次只编辑一张图片的一个区域");
      return update(args, row => {
        const i = integer(args.index, 0, row.regions.length - 1, "index");
        const patch = regionEdit(row, i, args);
        if (args.redrawWorkflow !== undefined) {
          const value = args.redrawWorkflow;
          if (!ports.automaticRedraw || typeof value !== "string" || value !== "auto" && !isRedrawProfile(value))
            throw new Error("自动重绘工作流无效或未启用");
          patch.redrawWorkflow = value === "auto" ? undefined : value;
        }
        if (!Object.keys(patch).length) throw new Error("没有指定可编辑的字段");
        if (args.redrawWorkflow !== undefined && Object.keys(patch).length === 1)
          return { ...row, regions: row.regions.map((region, index) => index === i ? { ...region, ...patch } : region) };
        return editImageRegion(row, i, patch);
      });
    },
    save: async (args: AppArgs) => {
      guard(args, true);
      if (!ports.dirty) return { saved: false, reason: "没有修改" };
      if (!await ports.save()) throw new Error("图片修改保存失败");
      return { saved: true };
    },
    import: async (args: AppArgs) => {
      guard(args, true);
      if (ports.dirty) throw new Error("请先保存图片修改");
      const row = item(args);
      if (!row.sourceFile) throw new Error("该图片没有可读取的原图");
      const path = mediaPath(args.path, ["png", "jpg", "jpeg", "webp", "bmp"]);
      if (await ports.replace(row, path) === false) throw new Error("译图替换失败");
      return { saved: true, id: row.id };
    },
    run: (args: AppArgs) => run(args, false),
    retry: (args: AppArgs) => run(args, true),
  };
}
