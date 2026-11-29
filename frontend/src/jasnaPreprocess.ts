export type JasnaPreprocess = { mode:"none"|"tiles"|"regions"|"hybrid"; tileSize:number|string; overlap:number|string;
  padding:number|string; minimumSize:number|string; feather:number|string };
export const defaultJasnaPreprocess:JasnaPreprocess={mode:"none",tileSize:1024,overlap:128,padding:96,minimumSize:512,feather:32};
export const jasnaPreprocessFields={
  tileSize:{label:"分块尺寸",min:256,max:2048,help:"按原图像素裁块，不提前缩小；较小分块有利于小目标检测，但处理次数更多。"},
  overlap:{label:"重叠宽度",min:0,max:1024,help:"相邻分块的基础重叠像素，最多为分块尺寸的一半；边缘块可能重叠更多。重叠更多会增加处理量。"},
  padding:{label:"区域扩边",min:0,max:512,help:"每个已有框独立扩展上下文，不合并相邻框。裁块仍由官方 Jasna 检测；未改动框需复核。"},
  minimumSize:{label:"最小裁块尺寸",min:256,max:2048,help:"小框居中扩展到这个尺寸，保留周边信息。普通裁块靠边时调整窗口；整图优先的末次补检将目标居中并反射填边，尺寸不变。"},
  feather:{label:"融合宽度",min:0,max:128,help:"分块模式在裁块外缘融合；区域模式只回贴目标框及此宽度的过渡带，不覆盖其他已有框。"},
} as const;
export type JasnaPreprocessNumber=keyof typeof jasnaPreprocessFields;
export function getJasnaPreprocess(value?:Partial<JasnaPreprocess>):JasnaPreprocess {return {...defaultJasnaPreprocess,...value};}
export function jasnaPreprocessKeys(value:JasnaPreprocess):JasnaPreprocessNumber[] {
  return value.mode==="tiles"?["tileSize","overlap","feather"]:(value.mode==="regions"||value.mode==="hybrid")?["padding","minimumSize","feather"]:[];
}
export function jasnaPreprocessBounds(key:JasnaPreprocessNumber,value:JasnaPreprocess) {
  const definition=jasnaPreprocessFields[key];
  const max=key==="overlap"?Math.max(0,Math.floor(Number(value.tileSize)/2)):key==="feather"&&value.mode==="tiles"?Math.min(definition.max,Math.floor(Number(value.overlap)/2)):definition.max;
  return {min:definition.min,max};
}
export function validateJasnaPreprocess(raw?:Partial<JasnaPreprocess>):{key:JasnaPreprocessNumber|"mode";message:string}|undefined {
  const value=getJasnaPreprocess(raw);
  if(!["none","tiles","regions","hybrid"].includes(value.mode))return {key:"mode",message:"请选择预处理方式"};
  for(const key of jasnaPreprocessKeys(value)) {
    const bounds=jasnaPreprocessBounds(key,value),number=Number(value[key]);
    if(String(value[key]).trim()===""||!Number.isInteger(number)||number<bounds.min||number>bounds.max)
      return {key,message:jasnaPreprocessFields[key].label+"需填写 "+bounds.min+"–"+bounds.max+" 的整数"};
  }
}
export function jasnaEffectivePreprocess(raw?:Partial<JasnaPreprocess>) {
  const value=getJasnaPreprocess(raw);
  return value.mode==="none"?undefined:Object.fromEntries([["mode",value.mode],["version",(value.mode==="regions"||value.mode==="hybrid")?2:1],...jasnaPreprocessKeys(value).map(key=>[key,Number(value[key])])]);
}
