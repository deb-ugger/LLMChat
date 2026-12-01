"""Fresh real detection through llmchat.exe's own Rust/worker route. No prediction caches."""
import argparse
from datetime import datetime,timezone,timedelta
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import time
import uuid
from PIL import Image
import numpy as np

ROOT=Path(__file__).resolve().parents[1]
def now():return datetime.now(timezone(timedelta(hours=8))).isoformat()
def save(path,data):path.write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf-8')
def load(name,path):
    s=importlib.util.spec_from_file_location(name,path);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);return m
def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--program',type=Path,default=ROOT/'dist-portable/llmchat.exe')
    args=parser.parse_args();args.output=args.output.resolve();args.output.mkdir(parents=True,exist_ok=True)
    if (args.output/'run.json').exists():parser.error('Choose a fresh run directory')
    dataset=ROOT/'dist-portable/training-datasets/f19ebaa1-403e-559e-87cc-8483d39cf589'
    samples=json.loads((dataset/'truth.json').read_text(encoding='utf-8'))['samples'];assert len(samples)==32
    queue=str(uuid.uuid4());run_id=str(uuid.uuid4());state=args.output/'state'
    profile={'engine':'jasna','operation':'batch','detectionMode':'detect','queryRefine':True,'steps':35,'strength':.4,'seed':111,
      'model':'basicvsrpp','secondary':'none','executable':'E:/jasna-windows-nvidia-0.12.4/jasna.exe',
      'python':'D:/anaconda3/envs/llmchat-schemes-py313/python.exe','stateDirectory':str(state),'outputDirectory':str(args.output/'previews'),
      'fileConflict':'overwrite','outdatedProgress':'start_over','sameAsInput':False,'promptId':str(uuid.uuid4()),
      'cli':{'--detection-model':'rfdetr-v6','--detection-score-threshold':'.25','--sd15-variants':'1','--sd15-freeu':True,'--fp16':True,'--output-pattern':'{original}_detected.png'},
      'jobs':[{'id':s['sha256'],'input':str(dataset/s['inputPath'])} for s in samples]}
    assert all('imageRegions' not in job and 'baseline' not in job for job in profile['jobs'])
    for sample in samples:assert hashlib.sha256((dataset/sample['inputPath']).read_bytes()).hexdigest()==sample['sha256']
    input_file=args.output/'input.json';output_file=args.output/'program-result.json';save(input_file,profile)
    record={'queueId':queue,'runId':run_id,'startedAt':now(),'status':'running','program':str(args.program.resolve()),
      'origin':'portable-executable-Rust-command-worker','oracle':False,'predictionCacheUsed':False,'images':32,'tenMinuteReviewAt':None}
    save(args.output/'run.json',record);started=time.perf_counter()
    with (args.output/'stdout.log').open('w',encoding='utf-8') as stdout,(args.output/'stderr.log').open('w',encoding='utf-8') as stderr:
        process=subprocess.run([str(args.program.resolve()),'--jasna-detection-test',str(input_file),str(output_file)],cwd=args.program.resolve().parent,
           stdin=subprocess.DEVNULL,stdout=stdout,stderr=stderr,creationflags=0x08000000,timeout=300)
    result=json.loads(output_file.read_text(encoding='utf-8')) if output_file.exists() else {'ok':False,'error':'No application result file'}
    if process.returncode or not result.get('ok'):
        record.update(status='failed',endedAt=now(),error=result.get('error','Application failed'),exitCode=process.returncode);save(args.output/'run.json',record);raise RuntimeError(record['error'])
    outcomes={r['id']:r for r in result['result']['items']};assert len(outcomes)==32
    if any(r.get('error') for r in outcomes.values()):
        record.update(status='failed',endedAt=now(),errors={k:r['error'] for k,r in outcomes.items() if r.get('error')});save(args.output/'run.json',record);raise RuntimeError('Detection item failed; inspect run.json')
    api=load('metrics',ROOT/'scripts/jasna-detect-eval.py');evaluation=load('evaluation',ROOT/'scripts/jasna-auto-detect-eval.py')
    before=[];after=[];whole=[];first_calls=refine_calls=0;all_rejected=[];alpha_changes=0
    for sample in samples:
        outcome=outcomes[sample['sha256']];assert outcome['detectionOnly']
        path=Path(outcome['detection']['reportPath']);assert path.is_relative_to(state)
        detection=json.loads(path.read_text(encoding='utf-8'));assert detection['threshold']==.25 and detection['usesProvidedRegions'] is False and detection['oldPredictionsPreserved']
        first_calls+=len(detection['calls']);refine_calls+=len(detection['confirmationCalls']);all_rejected.extend({'name':sample['name'],**r} for r in detection['rejectedConfirmations'])
        common={'name':sample['name'],'sha256':sample['sha256'],'truth':sample['trueRectangles']}
        before.append({**common,'predictions':detection['baseline']});after.append({**common,'predictions':detection['predictions']});whole.append({**common,'predictions':detection['calls'][0]['predictions']})
        with Image.open(dataset/sample['inputPath']) as image,Image.open(outcome['paths'][0]) as preview:
            alpha_changes+=int(np.sum(np.asarray(image.convert('RGBA'))[:,:,3]!=np.asarray(preview.convert('RGBA'))[:,:,3]))
    a=evaluation.details(type('API',(),{'metrics':api}),before);b=evaluation.details(type('API',(),{'metrics':api}),after);w=evaluation.details(type('API',(),{'metrics':api}),whole)
    assert all(set(api.matched_regions(x['truth'],x['predictions'])).issubset(api.matched_regions(y['truth'],y['predictions'])) for x,y in zip(before,after))
    strata={kind:{phase:evaluation.details(type('API',(),{'metrics':api}),[r for r in rows if ('s050' in r['name'] if kind=='half' else 'b08' in r['name'] if kind=='b08' else 'b12' in r['name'] and 's050' not in r['name'])]) for phase,rows in [('before',before),('after',after)]} for kind in ('b12','b08','half')}
    intact=all(hashlib.sha256((dataset/s['inputPath']).read_bytes()).hexdigest()==s['sha256'] for s in samples)
    record.update(status='done',endedAt=now(),seconds=time.perf_counter()-started,newFirstStageCalls=first_calls,newQueryConfirmationCalls=refine_calls,
      inferenceCalls=first_calls+refine_calls,oldMatchedRegionsPreserved=True,previewAlphaChangedPixels=alpha_changes,sourceHashesUnchanged=intact,
      resources=result['result'].get('resources'))
    assert intact and alpha_changes==0
    report={'run':record,'whole':w,'beforeQuery':a,'afterQuery':b,'strata':strata,'rejected':all_rejected,
       'limits':'Fresh GPU inference through the updated executable, not GUI clicking. Existing32 development fixtures, four original sources; not independent generalization.'}
    save(args.output/'report.json',report);save(args.output/'run.json',record)
    lines=['# 便携版真实自动检测与补检','',f'队列 `{queue}`；运行 `{run_id}`。',f'启动 {record["startedAt"]}，结束 {record["endedAt"]}，{record["seconds"]:.2f}秒。',
      '实际运行更新后的llmchat.exe，经Rust命令和内嵌worker；32张新鲜GPU推理，无旧检测输出、已有蒙版或GT候选。仅检测，不运行SD1.5重绘。',
      '', '| 流程 | 严格匹配 | 框覆盖 | 完全无相交框 | 额外预测 | 无码误报 |','|---|---:|---:|---:|---:|---:|']
    for name,g in [('原生整图',w),('自动窗口',a),('加入关联小查询确认',b)]:
        s=g['strictIoU03'];lines.append(f'| {name} | {s["truePositives"]}/48 | {g["coverage"]["coveredRegions"]}/48 | {g["zeroOverlapRegions"]} | {s["falsePositives"]} | {s["negativeFalsePositiveImages"]}/8 |')
    lines+=['',f'新原始检测调用{first_calls}次、小查询确认{refine_calls}次。旧命中全部保留，源文件未改，预览alpha变化{alpha_changes}像素。',
      '检测预览的绿框是原检测，橙框是小查询新增；详细查询、关联与拒绝原因位于state/detections。',
      '这是现有4原图/32变体的真实运行验证，不是新来源泛化测试；半强度和相邻框仍分别评分。']
    (args.output/'summary.md').write_text('\n'.join(lines)+'\n',encoding='utf-8');print('\n'.join(lines),flush=True)

if __name__=='__main__':main()
