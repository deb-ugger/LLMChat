import { Channel, invoke } from "@tauri-apps/api/core";
import { useAppCommands, type AppArgs } from "./appCommands";
import { confirmChange, requiredString } from "./systemCommands";
import { readTrainingEnvironmentDirectory, readTrainingPython } from "./trainingPythonSettings";
import { readDatasetCatalog, openTrainingDataset, labelDatasetImages, saveDatasetLabels, saveDatasetMasks, datasetParts,
  copyTrainingDataset, renameTrainingDataset, removeTrainingDataset, rememberDataset, importTrainingDataset,
  writeTrainingDatasetFile, type TrainingDataset, type DatasetPart } from "./benchmark/trainingDatasets";
import { readFileBytes } from "./localDocFile";

const config = () => ({ pythonPath:readTrainingPython(),environmentDir:readTrainingEnvironmentDirectory(),
  comfyDir:localStorage.getItem("llmchat-comfy-directory") || "" });
const reference = (args: AppArgs) => {
  const item = readDatasetCatalog().find(row => typeof args.id === "string" && (row.path === args.id || row.workId === args.id));
  if (!item) throw Error("请使用 datasets 返回的 workId 或清单路径");
  return item;
};
function open(args: AppArgs) {
  const row=reference(args);
  return openTrainingDataset(row.path,row.workId);
}
const remember = (dataset: TrainingDataset) => {
  rememberDataset(dataset.reference);
  return dataset.reference;
};
const writer = writeTrainingDatasetFile;
let last: unknown;
let events: Channel<unknown> | undefined;
function progress() {
  const channel = new Channel<unknown>();
  events = channel;
  channel.onmessage = value => { if(events === channel) last=value; };
  return channel;
}

export function useTrainingCommands() {
  useAppCommands("training", {
    status:()=>({event:last, datasets:readDatasetCatalog().length}),
    datasets:readDatasetCatalog,
    data:async args=>{
      const {data,reference:info}=await open(args);
      const offset=Number(args.offset ?? 0), limit=Number(args.limit ?? 50);
      if (!Number.isSafeInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>200) throw Error("分页范围无效");
      return { info, offset, rows:data.images.slice(offset,offset+limit).map(row=>({
        id:row.id,hash:row.sourceHash,name:row.name,width:row.width,height:row.height,annotation:row.annotation,
      })) };
    },
    import:async ({ paths,title })=>{
      if(!Array.isArray(paths)||!paths.length) throw Error("paths 需要图片路径数组");
      const files:File[]=[];
      for(const path of paths) {
        if(typeof path!=="string" || !/\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(path)) throw Error("无效图片路径");
        const file = new File([await readFileBytes(path)],path.split(/[\\/]/).at(-1)!);
        Object.defineProperty(file,"webkitRelativePath",{value:"images/"+files.length+"/"+file.name});
        files.push(file);
      }
      return remember(await importTrainingDataset(files,requiredString(title,"title"),writer,new AbortController().signal));
    },
    copy:async args=>remember(await copyTrainingDataset(await open(args),requiredString(args.title,"title"),writer,
      new AbortController().signal,{shareImages:args.shareImages===true})),
    rename:async args=>remember(await renameTrainingDataset(await open(args),requiredString(args.title,"title"),writer)),
    remove:async args=>{ confirmChange(args); await removeTrainingDataset(reference(args)); return { removed:true }; },
    label:async args=>{
      const {hashes, purpose, verdict}=args;
      if(!Array.isArray(hashes)||!hashes.length||!(purpose==="mosaic"||purpose==="text")||
          !(verdict==="present"||verdict==="none"||verdict==="unmarked")) throw Error("需要 hashes、purpose 和 verdict");
      const dataset=await open(args);
      const ids=new Set(dataset.data.images.map(row=>row.sourceHash));
      if(!hashes.every(hash=>ids.has(hash))) throw Error("图片不在当前数据集中");
      const samples=labelDatasetImages(dataset,new Set(hashes),purpose,verdict);
      return remember(await saveDatasetLabels(dataset,samples,dataset.parts,writer));
    },
    masks:async args=>{
      if(!Array.isArray(args.masks)) throw Error("缺少 masks");
      const masks=args.masks.map(row=>{
        if(!Array.isArray(row?.box)||row.box.length!==4 || row.part && !Object.hasOwn(datasetParts,row.part)) throw Error("无效的标注框");
        return {box:row.box as [number,number,number,number],part:(row.part||"") as DatasetPart|""};
      });
      return remember(await saveDatasetMasks(await open(args),requiredString(args.hash,"hash"),masks,writer));
    },
    environment:()=>invoke("probe_training_env",config()),
    prepare:args=>{confirmChange(args);return invoke("ensure_training_venv",{...config(),events:progress()});},
    "stop-prepare":()=>invoke("cancel_training_environment"),
    start:args=>{
      const datasetWorkId=reference(args).workId;
      const limit=Number(args.limit ?? 0),strategy=args.strategy ?? "compare";
      if(!datasetWorkId||!Number.isSafeInteger(limit)||limit<0||!["A","B","C","compare"].includes(String(strategy))) throw Error("请选择工作副本及有效训练参数");
      return invoke("start_training",{datasetWorkId,options:{...config(),limit,strategy},events:progress()});
    },
    stop:args=>invoke("cancel_training",{runId:requiredString(args.runId,"runId")}),
    runs:args=>invoke("list_training_runs",{datasetWorkId:reference(args).workId}),
    result:args=>invoke("read_training_result",{runId:requiredString(args.runId,"runId"),variant:args.variant}),
    model:()=>invoke("training_model_status",config()),
    enable:args=>{
      confirmChange(args);
      return invoke("enable_training_model",{...config(),runId:requiredString(args.runId,"runId"),variant:args.variant,expectedActiveHash:args.expectedActiveHash});
    },
    correct:args=>{
      confirmChange(args);
      return invoke("correct_training_label",{...config(),runId:requiredString(args.runId,"runId"),sample:args.sample,
        boxCoordinates:args.box,label:args.label});
    },
    describe:()=>({id:"datasets 返回的 workId 或 path",data:"id, offset?, limit?",import:"paths, title",
      label:"id, hashes, purpose, verdict",masks:"id, hash, masks[{box,part}]",start:"id, strategy?, limit?",result:"runId, variant?"}),
  });
}
