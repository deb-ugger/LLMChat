import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath,pathToFileURL} from "node:url";
import {build} from "esbuild";

// Reuse compiled Rust dependencies, without building or replacing the app.
// Optional: node frontend/scripts/jasna-region-pixels-check.mjs <queue-directory>
// A JSON array of native requests can include a pixel-aligned clean image in "reference".
// node frontend/scripts/jasna-region-pixels-check.mjs --requests <json-file>
const repo=fileURLToPath(new URL("../../",import.meta.url)),root=path.join(repo,"tmp/jasna-region-pixels");
fs.mkdirSync(root,{recursive:true});
const bundled=await build({stdin:{resolveDir:path.join(repo,"frontend/src"),loader:"tsx",contents:
  'export * from "./benchmark/jasnaRegionPixels";'},
  bundle:true,write:false,platform:"node",format:"esm"});
const modulePath=path.join(root,"comparison.mjs");
fs.writeFileSync(modulePath,bundled.outputFiles[0].text);
const {createJasnaRegionComparator}=await import(pathToFileURL(modulePath).href);
let calls=0;
const compare=createJasnaRegionComparator(async requests=>{calls++;return requests.map(({id})=>({id,comparison:{regions:[],wholeMean:0}}));});
const sample={boxes:[[0,0,2,2]],width:2,height:2};
const image={source:"original.png",sample,results:[{id:"a",path:"a.png"},{id:"b",path:"b.png"}]};
const first=compare(image);
assert.equal(compare(image),first,"in-flight request is shared");
await first;await compare(structuredClone(image));
assert.equal(calls,1,"revisiting an archived image does not reread pixels");
await compare({...image,results:[{id:"a",path:"new.png"}]});
assert.equal(calls,2,"different result files get a new comparison");
await compare({...image,results:[{id:"a"}]});
assert.equal(calls,2,"missing outputs are not decoded");
const noSource=await compare({...image,source:undefined});
assert.match(noSource[0].error,/原图路径/);
const failed=await createJasnaRegionComparator(async()=>{throw Error("读取失败");})(image);
assert.equal(failed.length,2);assert.match(failed[1].error,/读取失败/);

const deps=path.join(repo,"frontend/src-tauri/target/release/deps"),fingerprints=path.join(deps,"../.fingerprint");
const libs=fs.readdirSync(deps);
const library=name=>libs.find(file=>new RegExp("^lib"+name+"-[a-f0-9]+\\.rlib$").test(file));
const jsonLib=library("serde_json"),imageLib=library("image");
assert.ok(jsonLib&&imageLib,"需要现有 Rust Release 依赖缓存（image、serde_json），不会自动构建应用");
const fingerprint=file=>JSON.parse(fs.readFileSync(path.join(fingerprints,file.replace(/^lib/,"").replace(/\.rlib$/,""),
  file.startsWith("libserde_json")?"lib-serde_json.json":"lib-serde.json"),"utf8"));
const core=fingerprint(jsonLib).deps.find(row=>row[1]==="serde_core")[3];
const serdeLib=libs.filter(file=>/^libserde-[a-f0-9]+\.rlib$/.test(file))
  .find(file=>fingerprint(file).deps.find(row=>row[1]==="serde_core")[3]===core);
assert.ok(serdeLib,"serde and serde_json use the same dependency fingerprint");
const source=path.join(repo,"frontend/src-tauri/src/jasna_pixels.rs").replaceAll("\\","/");
const harness=path.join(root,"native.rs"),native=path.join(root,"native.exe"),raw=path.join(root,"native-results.json");
const requestFile=process.argv[2]==="--requests"?path.resolve(process.argv[3]):undefined;
const queue=!requestFile&&process.argv[2]&&path.resolve(process.argv[2]);
let runs=[];
if(queue) {
  runs=fs.readdirSync(queue,{withFileTypes:true}).filter(entry=>entry.isDirectory())
    .map(entry=>path.join(queue,entry.name,"run.json")).filter(file=>fs.existsSync(file))
    .map(file=>JSON.parse(fs.readFileSync(file,"utf8").replace(/^\uFEFF/,""))).sort((a,b)=>a.startedAt.localeCompare(b.startedAt));
  assert.ok(runs.length,"指定队列有运行记录");
}
const requests=requestFile?JSON.parse(fs.readFileSync(requestFile,"utf8")):runs.flatMap((run,config)=>run.images.map((image,index)=>({
  id:config+":"+index,source:image.path,output:run.results[image.id]?.path??"",boxes:image.regions,
})));
const requestPath=path.join(root,"requests.json");fs.writeFileSync(requestPath,JSON.stringify(requests));
const literal=value=>JSON.stringify(value.replaceAll("\\","/"));
fs.writeFileSync(harness,`#[path=${literal(source)}] mod jasna_pixels;
#[test] fn archive_report_and_reencoded_pixels() {
  let requests:Vec<jasna_pixels::PixelRequest>=serde_json::from_slice(&std::fs::read(${literal(requestPath)}).unwrap()).unwrap();
  let outcomes=jasna_pixels::compare_batch(&requests);
  std::fs::write(${literal(raw)},serde_json::to_vec_pretty(&outcomes).unwrap()).unwrap();
  let root=std::path::Path::new(${literal(root)});
  let original=root.join("alpha.png");let result=root.join("rgb.png");
  image::RgbaImage::from_pixel(2,2,image::Rgba([80,90,100,0])).save(&original).unwrap();
  image::RgbImage::from_pixel(2,2,image::Rgb([80,90,100])).save(&result).unwrap();
  assert_ne!(std::fs::read(&original).unwrap(),std::fs::read(&result).unwrap());
  let outcomes=jasna_pixels::compare_batch(&[
    jasna_pixels::PixelRequest{id:"same".into(),source:original.display().to_string(),output:result.display().to_string(),boxes:vec![[0,0,2,2]],reference:None},
    jasna_pixels::PixelRequest{id:"missing".into(),source:original.display().to_string(),output:root.join("missing.png").display().to_string(),boxes:vec![[0,0,2,2]],reference:None}]);
  assert_eq!(outcomes[0].comparison.as_ref().unwrap().regions[0].mean_abs,0.0);
  assert!(!outcomes[0].comparison.as_ref().unwrap().regions[0].changed);
  assert!(outcomes[1].error.is_some());
}`);
function run(command,args) {
  const result=spawnSync(command,args,{cwd:repo,encoding:"utf8",stdio:"inherit"});
  assert.equal(result.status,0,command+" "+args.join(" "));
}
run("rustc",["--edition=2021","--test",harness,"-L","dependency="+deps,
  "--extern","image="+path.join(deps,imageLib),"--extern","serde="+path.join(deps,serdeLib),
  "--extern","serde_json="+path.join(deps,jsonLib),"-o",native]);
run(native,[]);
const outcomes=JSON.parse(fs.readFileSync(raw,"utf8"));
if(requestFile) {
  assert.ok(outcomes.length>0,"请求清单为空");
  for(const [index,outcome] of outcomes.entries()) {
    assert.ok(outcome.comparison,outcome.error);
    if(requests[index].reference)assert.ok(outcome.comparison.reference,"没有参考图对照结果");
  }
  console.log("逐图参考对照："+raw);
}
if(runs.length) {
  const details=[],errors=[];
  for(const outcome of outcomes) {
    const [config,image]=outcome.id.split(":").map(Number);
    if(outcome.error){errors.push({label:runs[config].label,image:image+1,error:outcome.error});continue;}
    outcome.comparison.regions.forEach((region,index)=>details.push({label:runs[config].label,config,image:image+1,region:index+1,
      width:region.width,height:region.height,meanAbs:region.meanAbs,changedFrac:region.changedFrac,
      wholeMean:outcome.comparison.wholeMean,state:region.changed?"有改动":"未动"}));
  }
  const keys=[...new Set(details.map(row=>row.image+":"+row.region))]
    .filter(key=>runs.every((_,config)=>details.some(row=>row.config===config&&row.image+":"+row.region===key)));
  const table=["| 图片 / 红框 | "+runs.map(run=>run.label).join(" | ")+" |",
    "| --- | "+runs.map(()=>"---").join(" | ")+" |",...keys.map(key=>{
      const [image,region]=key.split(":").map(Number);
      return "| "+image+" / "+region+" | "+runs.map((_,config)=>details.find(row=>row.config===config&&row.image===image&&row.region===region)?.state??"").join(" | ")+" |";
    })];
  const elapsed=runs.map(run=>({label:run.label,seconds:run.elapsedMs/1000}));
  fs.writeFileSync(path.join(root,"report.json"),JSON.stringify({queue,elapsed,details,errors},null,2));
  fs.writeFileSync(path.join(root,"report.md"),table.join("\n")+"\n\n"+elapsed.map(row=>row.label+"："+row.seconds.toFixed(3)+" 秒").join("\n\n")+"\n\n尺寸或读取错误："+errors.length+"\n"+
    errors.map(row=>row.label+" · 图片 "+row.image+"："+row.error).join("\n"));
  fs.writeFileSync(path.join(root,"details.csv"),"配置,图片,红框,宽,高,meanAbs,changedFrac,wholeMean\n"+details.map(row=>
    [row.label,row.image,row.region,row.width,row.height,row.meanAbs,row.changedFrac,row.wholeMean].join(",")).join("\n"));
  if(path.basename(queue)==="40cb37f8-a203-45d9-b20d-5f0230b5f4cf") {
    assert.equal(runs.length,7);assert.equal(details.length,49);assert.equal(errors.length,0);
    const states=(image,region)=>details.filter(row=>row.image===image&&row.region===region).map(row=>row.state);
    assert.ok(states(4,2).every(state=>state==="未动"));assert.ok(states(6,1).every(state=>state==="未动"));
    assert.deepEqual(states(2,1),["有改动","未动","未动","未动","有改动","未动","未动"]);
    assert.ok(states(5,1).every(state=>state==="有改动"));
    assert.deepEqual(details.filter(row=>row.config===2).map(row=>row.state),details.filter(row=>row.config===6).map(row=>row.state));
  }
  console.log(table.join("\n"));console.log("Compared "+details.length+" regions; errors: "+errors.length);
}
console.log("Passed: cache reuse, changed output invalidation, missing paths, errors; native RGB/alpha/threshold/region/dimension checks.");
