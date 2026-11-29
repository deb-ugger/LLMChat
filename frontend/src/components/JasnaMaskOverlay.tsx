import type { MosaicBox } from "../gameMosaic";

export function JasnaMaskOverlay({boxes,width,height,changed,selected}:{boxes:readonly MosaicBox[];width:number;height:number;changed?:readonly boolean[];selected?:number}) {
  if(!boxes.length)return null;
  return <svg className="jasna-input-mask-overlay" viewBox={`0 0 ${width} ${height}`} aria-label="输入蒙版" role="img">
    {boxes.map((box,index)=><rect key={index} x={box[0]} y={box[1]} width={box[2]-box[0]} height={box[3]-box[1]} vectorEffect="non-scaling-stroke" data-change={changed?.[index]?"changed":undefined} data-selected={selected===index?true:undefined} style={changed?.[index]?{fill:"none"}:undefined}/>)}
  </svg>;
}
