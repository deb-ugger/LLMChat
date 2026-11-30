export function jasnaComparisonLayout(width:number,height:number,count:number,aspect:number,requestedColumns=0) {
  const gap=12,minWidth=360,chrome=120;
  const maximum=Math.max(1,Math.min(count,Math.floor((width+gap)/(minWidth+gap))));
  const columns=Math.max(1,Math.min(maximum,requestedColumns||3));
  const cellWidth=(width-gap*(columns-1))/columns;
  // Keep portrait details visible as well as landscape canvases. Extra rows scroll.
  const minimumCanvas=Math.max(352,Math.min(240,Math.max(0,cellWidth-32))/Math.min(1,aspect)+32);
  const minimumHeight=Math.ceil(minimumCanvas+chrome);
  return {columns,maximum,height:Math.max(minimumHeight,Math.floor(Math.min(cellWidth/aspect+chrome,height)))};
}
