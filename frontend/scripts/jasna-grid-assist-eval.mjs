// Score the actual app's pixel-grid proposals; no truth boxes select candidates.
import {build} from 'esbuild';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const root=fileURLToPath(new URL('../../',import.meta.url));
const dataset=path.join(root,'dist-portable/training-datasets/f19ebaa1-403e-559e-87cc-8483d39cf589');
const output=process.argv[2]??path.join(root,'tmp/codex-jasna-small-region-assist-20261130');
const python=process.argv[3]??'D:/anaconda3/envs/llmchat-schemes-py313/python.exe';
const bundle=await build({entryPoints:[path.join(root,'frontend/src/gameMosaicGrid.ts')],bundle:true,write:false,platform:'node',format:'esm'});
const {scanMosaicPixels}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const truth=JSON.parse(readFileSync(path.join(dataset,'truth.json'),'utf8')).samples;
const selected=new Set(JSON.parse(readFileSync(path.join(dataset,'subsets.json'),'utf8')).detection);
const samples=truth.filter(sample=>selected.has(sample.sha256)||['ref-deepseek-portrait-b08.png','ref-deepseek-portrait-b12-s050.png'].includes(sample.name));
const rows=[];
for(const sample of samples){
  const rgba=execFileSync(python,['-X','utf8','-B','-c','import sys;from PIL import Image;sys.stdout.buffer.write(Image.open(sys.argv[1]).convert("RGBA").tobytes())',path.join(dataset,sample.inputPath)],{maxBuffer:64*1024*1024,windowsHide:true});
  const started=performance.now();
  const scan=scanMosaicPixels(new Uint8ClampedArray(rgba),sample.width,sample.height);
  rows.push({name:sample.name,case:sample.case,inputPath:sample.inputPath,sha256:sample.sha256,truth:sample.trueRectangles,
    predictions:scan.boxes.map(box=>({box,score:1,class:0,maskNonempty:true})),seconds:(performance.now()-started)/1000});
}
mkdirSync(output,{recursive:true});
writeFileSync(path.join(output,'grid-proposals.json'),JSON.stringify({protocol:'Unconfirmed proposals from existing scanMosaicPixels; no model inference or truth-guided crops',rows},null,2));
console.log(JSON.stringify({images:rows.length,candidates:rows.reduce((sum,row)=>sum+row.predictions.length,0),perImage:rows.map(row=>[row.name,row.predictions.length])}));
