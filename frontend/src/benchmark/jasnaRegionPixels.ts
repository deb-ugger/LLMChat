import { isDetectionPreview } from "./jasnaOverview";
import { invoke } from "@tauri-apps/api/core";
import type { JasnaImageComparison } from "./jasnaImageComparisons";

export type JasnaRegionPixels = { width:number; height:number; meanAbs:number; changedFrac:number; changed:boolean };
type ReferenceError = { samples:number; input:number|null; output:number|null };
export type JasnaReferenceComparison = {
  maskedPixels:number; outsidePixels:number; outsideChangedPixels:number;
  maskedRgb:ReferenceError; interiorGradient:ReferenceError; boundaryGradient:ReferenceError;
};
export type JasnaPixelComparison = { regions:JasnaRegionPixels[]; wholeMean:number; reference?:JasnaReferenceComparison };
export type JasnaPixelOutcome = { id:string; comparison?:JasnaPixelComparison; error?:string };
export type JasnaPixelRequest = { id:string; source:string; output:string; boxes:readonly (readonly number[])[]; reference?:string };

export const compareJasnaPixels = (requests:JasnaPixelRequest[]) =>
  invoke<JasnaPixelOutcome[]>("compare_jasna_regions",{requests});

// Scope the cache to one open result window. Only immutable numeric results are
// retained; revisiting a picture neither rereads nor decodes its files.
export function createJasnaRegionComparator(
  compare=compareJasnaPixels,
) {
  const cache=new Map<string,Promise<JasnaPixelOutcome[]>>();
  return (image:JasnaImageComparison) => {
    const requests:JasnaPixelRequest[]=image.results.filter(result=>!isDetectionPreview(result.outcome)&&result.path&&(result.sample??image.sample).boxes?.length)
      .map(result=>({id:result.id,source:image.source??"",output:result.path!,boxes:(result.sample??image.sample).boxes!}));
    const key=JSON.stringify(requests);
    let pending=cache.get(key);
    if(!pending) {
      pending=!requests.length?Promise.resolve([]):!image.source
        ?Promise.resolve(requests.map(({id})=>({id,error:"找不到原图路径，无法比较蒙版"})))
        :compare(requests).catch(error=>requests.map(({id})=>({id,error:String(error)})));
      cache.set(key,pending);
    }
    return pending;
  };
}
