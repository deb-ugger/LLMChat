import { useLayoutEffect, useRef } from "react";
import { registerAppCommands, type AppArgs } from "./appCommands";
import { gameFlowGroups } from "./gameFlowStages";
import { gameEntrySceneLocations, gameEntrySceneTranslations, gameSceneKey, gameSceneReference,
  type GameSceneProject, type GameSceneTranslation } from "./gameTextScenes";
import { currentGameSemanticReview, gameTextManuallyConfirmed, type GameSemanticEntry } from "./gameTextSemantics";
import { redactRuntimeMessage } from "./runtimeLog";

type TextSource = {
  scope?: string; target: string; ready: boolean; busy: boolean; dirty: boolean; preview?: boolean;
  project: () => GameSceneProject | null;
  problem: (entry: GameSemanticEntry) => string;
  validate: (source: string, translation: string) => string;
  select: (ids: Set<string>, selected: boolean) => void;
  edit: (id: string, patch: Partial<GameSemanticEntry>) => void;
  editScene?: (value: GameSceneTranslation) => void;
  save: () => Promise<boolean | string>;
  retry: (entry: GameSemanticEntry) => Promise<void>;
  import: (path: string, mode: "fill" | "replace") => Promise<unknown>;
  applyImport?: () => Promise<boolean>;
  cancelImport?: () => void;
};

type Reader = () => TextSource;
const sources = new Set<Reader>();
const writing = new Set<string>();
let unregister: (() => void) | undefined;
const active = () => [...sources].map(read => read()).filter(row => row.scope);

function resolve(args: AppArgs, write = false) {
  const candidates = active().filter(row => args.scope === undefined || args.scope === row.scope);
  if (candidates.length !== 1) throw new Error("请从 status 选择一个已打开的游戏工程 scope");
  const access = candidates[0], scope = access.scope!;
  const project = access.project();
  if (!access.ready || !project) throw new Error("请先读取工程并完成文本扫描");
  if (args.target !== undefined && args.target !== access.target) throw new Error("当前目标语言与请求不一致");
  if (write && (access.busy || writing.has(scope))) throw new Error("工程正在处理任务，当前不能修改文本");
  return {access,scope,project};
}

function entryFor(project: GameSceneProject, args: AppArgs) {
  const entry = project.entries.find(item=>item.id === args.id);
  if (!entry) throw new Error("当前工程中找不到该条目 id");
  if (args.source !== undefined && args.source !== entry.source) throw new Error("条目原文已变更，请重新读取");
  return entry;
}

function list(args: AppArgs) {
  const {access,scope,project} = resolve(args);
  const {offset=0,limit=50,filter="all",query=""} = args;
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 ||
      typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 200 ||
      typeof filter !== "string" || !["all","selected","failed","pending"].includes(filter) || typeof query !== "string")
    throw new Error("分页、筛选或搜索参数无效，请查询 describe");
  const items = [];
  let total = 0;
  for (const entry of project.entries) {
    if (filter === "selected" && !entry.selected || query && !entry.source.includes(query) && !entry.translation.includes(query)) continue;
    const pending = !entry.translation.trim() || !!entry.translationTarget && entry.translationTarget !== access.target;
    const problem = filter === "failed" ? access.problem(entry) : undefined;
    if (filter === "pending" && !pending || filter === "failed" && !problem) continue;
    if (total++ < offset || items.length >= limit) continue;
    items.push({id:entry.id,source:entry.source,translation:entry.translation,translationTarget:entry.translationTarget,
      selected:entry.selected,pending,error:redactRuntimeMessage(problem ?? access.problem(entry)),file:entry.file,locator:entry.locator,
      review:currentGameSemanticReview(entry,access.target)?.state,confirmed:gameTextManuallyConfirmed(entry,access.target),
      sceneCount:entry.dialoguePositions?.length ?? 0});
  }
  return {scope,target:access.target,preview:!!access.preview,total,offset,items,nextOffset:offset+items.length<total?offset+items.length:undefined};
}

function sceneRows(project: GameSceneProject, entry: GameSemanticEntry, target: string) {
  const records = new Map(gameEntrySceneTranslations(project,entry,target).map(scene=>[gameSceneKey(scene),scene]));
  return gameEntrySceneLocations(project,entry).map(({location})=>{
    const key = gameSceneKey(location);
    const row = gameSceneReference(entry,target,records.size>0,records.get(key));
    return {key,location,translation:row.translation,error:redactRuntimeMessage(row.error),
      review:currentGameSemanticReview(row,target)?.state,confirmed:gameTextManuallyConfirmed(row,target)};
  });
}

function edit(args: AppArgs, access: TextSource, project: GameSceneProject, confirm: boolean) {
  const entry = entryFor(project,args);
  const target = access.target;
  if (confirm && !access.editScene) throw new Error("Unity 文本请使用 edit 后保存");
  const multiple = (entry.dialoguePositions?.length ?? 0) > 1;
  const scene = args.sceneKey !== undefined ? sceneRows(project,entry,target).find(row=>row.key===args.sceneKey) : undefined;
  if (args.sceneKey !== undefined && (!scene || !multiple || !access.editScene)) throw new Error("场景位置无效");
  if (multiple && !scene && args.allScenes !== true) throw new Error("重复原文须指定 sceneKey，覆盖通用译文及场景差异时设 allScenes=true");
  if (scene && args.allScenes) throw new Error("不能同时指定 sceneKey 和 allScenes");
  const previous = scene ? scene.translation : entry.translationTarget && entry.translationTarget !== target ? "" : entry.translation;
  const translation = confirm && args.translation === undefined ? previous : args.translation;
  if (typeof translation !== "string" || !translation.trim()) throw new Error("请输入非空译文");
  const error = access.validate(entry.source,translation);
  if (error) throw new Error(error);
  const semanticReview = confirm ? {translation,target,state:"checked" as const,reason:"人工确认当前译文",issues:[]} : undefined;
  if (scene) access.editScene!({...scene.location,source:entry.source,target,translation,error:"",contextKnown:true,semanticReview});
  else access.edit(entry.id,{translation,screeningDraft:undefined,layoutDraft:undefined,layoutDraftTarget:undefined,rejectedTranslation:undefined,semanticReview});
  return {id:entry.id,target,sceneKey:scene?.key,confirmed:confirm};
}

function mutate(action: string) {
  return async (args: AppArgs) => {
    const {access,scope,project} = resolve(args,true);
    if (access.preview && !["apply-import","cancel-import","edit"].includes(action))
      throw new Error("请先应用或取消 Unity 导入预览");
    writing.add(scope);
    try {
      switch (action) {
        case "select": {
          if (!Array.isArray(args.ids) || !args.ids.length || typeof args.selected !== "boolean") throw new Error("需要非空 ids 数组和布尔型 selected");
          const ids = new Set<string>(args.ids);
          if (project.entries.filter(entry=>ids.has(entry.id)).length !== ids.size) throw new Error("部分条目 id 不属于当前工程");
          access.select(ids,args.selected);
          return {count:ids.size,selected:args.selected};
        }
        case "edit": case "confirm": return edit(args,access,project,action==="confirm");
        case "save": {
          const saved = await access.save();
          if (!saved) throw new Error("文本修改未能保存");
          return {saved:true,path:typeof saved === "string" ? saved : undefined};
        }
        case "retry": {
          const entry = entryFor(project,args);
          if (!access.problem(entry)) throw new Error("当前条目没有可重试的错误");
          await access.retry(entry);
          return {id:entry.id,retried:true};
        }
        case "import": {
          const {path,mode="fill"} = args;
          if (typeof path !== "string" || !/^(?:[a-z]:[\\/]|\/).+\.(json|csv)$/i.test(path) || mode !== "fill" && mode !== "replace")
            throw new Error("请提供 JSON 或 CSV 文件绝对路径及 fill 或 replace 导入方式");
          if (access.dirty) throw new Error("请先保存当前文本修改");
          return await access.import(path,mode);
        }
        case "apply-import":
          if (!access.preview || !access.applyImport || !await access.applyImport()) throw new Error("导入预览不存在或未通过校验");
          return {applied:true};
        case "cancel-import":
          if (!access.preview || !access.cancelImport) throw new Error("没有待取消的导入预览");
          access.cancelImport();
          return {cancelled:true};
      }
    } finally { writing.delete(scope); }
  };
}

export function registerGameTextSource(read: Reader) {
  sources.add(read);
  unregister ??= registerAppCommands("game-text",{
    describe:()=>({flowGroups:gameFlowGroups.text,scope:"从 status 获取，只有一个工程时可省略。可传 target、source 核对目标语言与单条原文。",
      list:"offset 从 0 起，limit 为 1–200，filter 可选 all、selected、failed、pending，query 搜索原文和译文",
      select:"ids 数组和 selected 布尔值",edit:"id 和 translation。多场景原文还需 sceneKey 或 allScenes=true",
      scenes:"按 id 返回场景和 sceneKey",confirm:"RPG/WOLF 按 id 人工确认，translation 可省略，场景规则同 edit",
      save:"保存当前工程文本",retry:"按 id 重试失败条目，会调用翻译服务",
      import:"path 为本机 JSON 或 CSV 文件绝对路径，mode 为 fill 或 replace，默认填补空译文",
      "apply-import":"应用 Unity 导入预览并保存","cancel-import":"放弃 Unity 导入预览"}),
    status:()=>({projects:active().map(source=>({scope:source.scope,target:source.target,ready:source.ready,
      busy:source.busy || writing.has(source.scope!),dirty:source.dirty,preview:!!source.preview,total:source.project()?.entries.length??0}))}),
    list,
    scenes:args=>{
      const {access,project}=resolve(args);
      if (!access.editScene) throw new Error("此工程不支持分场景编辑");
      const entry=entryFor(project,args);
      return {id:entry.id,target:access.target,source:entry.source,items:sceneRows(project,entry,access.target)};
    },
    select:mutate("select"),edit:mutate("edit"),confirm:mutate("confirm"),save:mutate("save"),retry:mutate("retry"),
    import:mutate("import"),"apply-import":mutate("apply-import"),"cancel-import":mutate("cancel-import"),
  });
  return () => {
    sources.delete(read);
    if (!sources.size) { unregister?.(); unregister=undefined; }
  };
}

export function useGameTextCommands(source: TextSource) {
  const latest=useRef(source);
  useLayoutEffect(()=>{latest.current=source;});
  useLayoutEffect(()=>registerGameTextSource(()=>latest.current),[]);
}
