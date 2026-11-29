export function jasnaComparisonLayout(width:number,height:number,count:number,aspect:number) {
  const gap=12,minWidth=280,minHeight=300,chrome=114;
  const maximum=Math.max(1,Math.min(count,Math.floor((width+gap)/(minWidth+gap))));
  let best:{columns:number;height:number;score:number}|undefined;
  for(let columns=1;columns<=maximum;columns++) {
    const rows=Math.ceil(count/columns),rowHeight=(height-gap*(rows-1))/rows,cellWidth=(width-gap*(columns-1))/columns;
    if(rowHeight<minHeight)continue;
    const score=Math.min(cellWidth/aspect,rowHeight-chrome);
    if(!best||score>best.score)best={columns,height:Math.floor(rowHeight),score};
  }
  if(best)return {columns:best.columns,height:best.height};
  const visibleRows=Math.max(1,Math.min(Math.ceil(count/maximum),Math.floor((height+gap)/(minHeight+gap))));
  return {columns:maximum,height:Math.max(minHeight,Math.floor((height-gap*(visibleRows-1))/visibleRows))};
}
