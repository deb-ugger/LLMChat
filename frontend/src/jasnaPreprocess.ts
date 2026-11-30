export type JasnaPreprocess = { mode:"none"|"tiles"|"regions"|"hybrid"|"remosaic"; tileSize:number|string; overlap:number|string;
  padding:number|string; minimumSize:number|string; feather:number|string; context:"regions"|"grid"; remosaicFallback:boolean; fallbackExpansion:number|string; smallRegionRetry:boolean; gridRetry:boolean; mosaicBlockSize:number|string; mosaicRetryExpansion:number|string };
export const defaultJasnaPreprocess:JasnaPreprocess={mode:"none",tileSize:1024,overlap:128,padding:96,minimumSize:512,feather:32,context:"regions",remosaicFallback:false,fallbackExpansion:0,smallRegionRetry:false,gridRetry:false,mosaicBlockSize:8,mosaicRetryExpansion:16};
export const jasnaPreprocessFields={
  tileSize:{label:"分块尺寸",min:256,max:2048,help:"按原图像素裁块，不提前缩小；较小分块有利于小目标检测，但处理次数更多。"},
  overlap:{label:"重叠宽度",min:0,max:1024,help:"相邻分块的基础重叠像素，最多为分块尺寸的一半；边缘块可能重叠更多。重叠更多会增加处理量。"},
  padding:{label:"区域扩边",min:0,max:512,help:"每个已有框独立扩展上下文，不合并相邻框。裁块仍由官方 Jasna 检测；未改动框需复核。"},
  minimumSize:{label:"最小裁块尺寸",min:256,max:2048,help:"小框居中扩展到这个尺寸，保留周边信息。靠边时调整上下文窗口以限制在原图内，裁块尺寸不变。"},
  feather:{label:"融合宽度",min:0,max:128,help:"分块模式在裁块外缘融合；区域模式只回贴目标框及此宽度的过渡带，不覆盖其他已有框。"},
  fallbackExpansion:{label:"弱框外扩",min:0,max:128,help:"原图处理后的弱框重打码时，蒙版向外扩展的像素数。0表示不外扩，仍会重打码补检一次。沿用首轮窗口，不依赖网格候选；保留已有改动。"},
  mosaicBlockSize:{label:"马赛克块大小",min:2,max:128,help:"按原色平均生成方块像素化，保留整体颜色和轮廓；像素块约为此尺寸，边缘按区域大小调整。过大可能丢失过多结构，过小可能仍被漏检，不能保证一定识别。只改临时输入。"},
  mosaicRetryExpansion:{label:"补检外扩",min:0,max:128,help:"0关闭重试。首轮通道差大于8的像素占比不超过1%的蒙版，外扩此像素后，从原图重新打码并补检一次。沿用首轮裁块窗口，不重新选尺度；保留已有改动及其他蒙版。"},
} as const;
export type JasnaPreprocessNumber=keyof typeof jasnaPreprocessFields;
export function getJasnaPreprocess(value?:Partial<JasnaPreprocess>):JasnaPreprocess {return {...defaultJasnaPreprocess,...(value?.mode==="remosaic"?{context:"grid" as const}:{}),...value};}
export function jasnaPreprocessKeys(value:JasnaPreprocess):JasnaPreprocessNumber[] {
  if(value.mode==="tiles")return ["tileSize","overlap","feather"];
  if(!["regions","hybrid","remosaic"].includes(value.mode))return [];
  const context:JasnaPreprocessNumber[]=value.context==="grid"?["feather"]:["padding","minimumSize","feather"];
  return value.mode==="remosaic"?[...context,"mosaicBlockSize","mosaicRetryExpansion"]:value.mode==="regions"&&value.remosaicFallback?[...context,"mosaicBlockSize","fallbackExpansion"]:context;
}
export function jasnaPreprocessBounds(key:JasnaPreprocessNumber,value:JasnaPreprocess) {
  const definition=jasnaPreprocessFields[key];
  const max=key==="overlap"?Math.max(0,Math.floor(Number(value.tileSize)/2)):key==="feather"&&value.mode==="tiles"?Math.min(definition.max,Math.floor(Number(value.overlap)/2)):definition.max;
  return {min:definition.min,max};
}
export function validateJasnaPreprocess(raw?:Partial<JasnaPreprocess>):{key:JasnaPreprocessNumber|"mode"|"context"|"smallRegionRetry"|"gridRetry"|"remosaicFallback";message:string}|undefined {
  const value=getJasnaPreprocess(raw);
  if(!["none","tiles","regions","hybrid","remosaic"].includes(value.mode))return {key:"mode",message:"请选择预处理方式"};
  if(!["regions","grid"].includes(value.context)||value.context==="grid"&&!["regions","remosaic"].includes(value.mode))return {key:"context",message:"请选择区域或网格候选上下文"};
  if(typeof value.smallRegionRetry!=="boolean")return {key:"smallRegionRetry",message:"小区域补检需为开关值"};
  if(typeof value.remosaicFallback!=="boolean")return {key:"remosaicFallback",message:"弱框重打码补检需为开关值"};
  if(value.remosaicFallback&&(value.mode!=="regions"||value.context!=="regions"||value.smallRegionRetry||value.gridRetry))return {key:"remosaicFallback",message:"弱框重打码补检使用已有框窗口，不能叠加小区域或网格补检"};
  if(typeof value.gridRetry!=="boolean")return {key:"gridRetry",message:"网格补检需为开关值"};
  for(const key of jasnaPreprocessKeys(value)) {
    const bounds=jasnaPreprocessBounds(key,value),number=Number(value[key]);
    if(String(value[key]).trim()===""||!Number.isInteger(number)||number<bounds.min||number>bounds.max)
      return {key,message:jasnaPreprocessFields[key].label+"需填写 "+bounds.min+"–"+bounds.max+" 的整数"};
  }
}
export function jasnaEffectivePreprocess(raw?:Partial<JasnaPreprocess>) {
  const value=getJasnaPreprocess(raw);
  const small=value.smallRegionRetry&&value.context!=="grid"&&(value.mode==="regions"||value.mode==="hybrid"),grid=value.gridRetry&&value.context!=="grid"&&(value.mode==="regions"||value.mode==="hybrid");
  const version=value.remosaicFallback?6:value.mode==="remosaic"?2:value.mode==="hybrid"?(grid?5:small?4:3):value.mode==="regions"?(value.context==="grid"?5:grid?4:small?3:2):1;
  const context=value.context==="grid"?[["context","grid"],["padding",96],["minimumSize",256]]:value.mode==="remosaic"?[["context","regions"]]:[];
  return value.mode==="none"?undefined:Object.fromEntries([["mode",value.mode],["version",version],...context,...(value.remosaicFallback?[["remosaicFallback",true]]:[]),...(small?[["smallRegionRetry",true]]:[]),...(grid?[["gridRetry",true]]:[]),...jasnaPreprocessKeys(value).map(key=>[key,Number(value[key])])]);
}
