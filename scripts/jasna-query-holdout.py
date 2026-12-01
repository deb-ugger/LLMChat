"""Frozen small-query rule: source-separated development replay, not an unseen test set."""
import argparse
from datetime import datetime,timezone,timedelta
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import time
import uuid
from PIL import Image,ImageOps

ROOT=Path(__file__).resolve().parents[1]
FROZEN='298071d'
FROZEN_FILES=['scripts/jasna-query-refine.py','scripts/jasna-auto-detect.py','scripts/jasna-detect-eval.py','scripts/jasna-trt-parity.py']
def load(name,path):
    spec=importlib.util.spec_from_file_location(name,path);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module
rule=load('frozen_rule',ROOT/'scripts/jasna-query-refine.py');api=rule.api
def now():return datetime.now(timezone(timedelta(hours=8))).isoformat()
def save(path,data):
    temporary=path.with_suffix('.tmp');temporary.write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf-8');temporary.replace(path)
def source_role(name):
    return next(role for role in ['gpt','deepseek','grok','claude'] if '-'+role+'-' in name)
def select_cohort(rows):
    return [row for row in rows if source_role(row['name']) in ('gpt','claude') or 'clean-control' in row['name']]
def canonical_hash(value):return hashlib.sha256(value.replace(b'\r\n',b'\n')).hexdigest()
def verify_frozen_sources():
    result={}
    for path in FROZEN_FILES:
        frozen=subprocess.check_output(['git','show',FROZEN+':'+path],cwd=ROOT);current=(ROOT/path).read_bytes()
        if canonical_hash(frozen)!=canonical_hash(current):raise ValueError('Frozen rule/backend source changed: '+path)
        result[path]=canonical_hash(current)
    return result
def stage_rectangles(row):
    width=max(p['rectangle'][2] for p in row['windows']);height=max(p['rectangle'][3] for p in row['windows'])
    result=[(0,0,width,height)]
    for plan in row['windows']:
        rect=tuple(plan['rectangle'])
        if rect not in result:result.append(rect)
    return result
def complete_stage_cache(geometry,cached):
    if cached is None:return None
    if geometry['sha256']!=cached['sha256']:raise ValueError('Cached input changed')
    expected=set(stage_rectangles(geometry));calls=cached['calls']
    if len(calls)!=len(expected) or {tuple(c['rectangle']) for c in calls}!=expected or any(len(c.get('queries',[]))!=200 for c in calls):
        raise ValueError('Incomplete stored FP16 query cache: '+geometry['name'])
    return cached
def collect_stage(image,geometry,detector):
    calls=[]
    sources={tuple(p['rectangle']):p['sources'] for p in geometry['windows']}
    for index,rect in enumerate(stage_rectangles(geometry)):
        if index==0:predictions,queries=detector.detect(image)
        else:
            with image.crop(rect) as crop:local,queries=detector.detect(crop)
            predictions=[api.mark_window_edges(api.translate(p,rect),rect,image.size) for p in local]
        calls.append({'rectangle':list(rect),'sources':['whole'] if index==0 else sources[rect],'predictions':predictions,'queries':queries})
    raw=api.metrics.combined_predictions([p for call in calls for p in call['predictions']])
    baseline,_=api.suppress_clipped_duplicates(raw)
    return {'name':geometry['name'],'sha256':geometry['sha256'],'calls':calls,'predictions':baseline}
def confirmation_lookup(cached,sha):
    if cached is None:return {}
    if cached['sha256']!=sha:raise ValueError('Confirmation cache input changed')
    result={tuple(c['rectangle']):c for c in cached['calls']}
    if len(result)!=len(cached['calls']):raise ValueError('Duplicate stored confirmation window')
    return result

def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--output',required=True,type=Path)
    parser.add_argument('--dataset',type=Path,default=ROOT/'dist-portable/training-datasets/f19ebaa1-403e-559e-87cc-8483d39cf589')
    parser.add_argument('--installation',type=Path,default=Path('E:/jasna-windows-nvidia-0.12.4'))
    args=parser.parse_args();args.output=args.output.resolve();args.output.mkdir(parents=True,exist_ok=True)
    if (args.output/'run.json').exists():parser.error('Choose a fresh run directory')
    frozen=verify_frozen_sources()
    automatic=ROOT/'tmp/codex-jasna-auto-detect-20261201';parity=ROOT/'tmp/codex-jasna-trt-parity-20261201/validation';confirmation=ROOT/'tmp/codex-jasna-query-refine-20261201/validation'
    geometry=select_cohort(json.loads((automatic/'predictions.json').read_text(encoding='utf-8'))['rows'])
    assert len(geometry)==20 and sum('clean-control' in r['name'] for r in geometry)==8
    old_gpu=json.loads((parity/'run.json').read_text(encoding='utf-8'));old_confirm=json.loads((confirmation/'run.json').read_text(encoding='utf-8'))
    assert old_gpu['status']==old_confirm['status']=='done' and old_gpu['threshold']==old_confirm['finalThreshold']==.25
    cached_gpu={r['sha256']:r for r in json.loads((parity/'predictions.json').read_text(encoding='utf-8'))['rows']}
    cached_confirm={r['sha256']:r for r in json.loads((confirmation/'predictions.json').read_text(encoding='utf-8'))['rows']}
    complete={row['sha256']:complete_stage_cache(row,cached_gpu.get(row['sha256'])) for row in geometry}
    record={'queueId':str(uuid.uuid4()),'runId':str(uuid.uuid4()),'startedAt':now(),'status':'initializing',
       'commit':subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip(),'frozenRuleCommit':FROZEN,'frozenSources':frozen,
       'independence':'Source-separated development replay; GPT/Claude were not in rule-selection AB but were used upstream. No fully unseen original source.',
       'oracle':False,'restorationLoaded':False,'finalThreshold':.25,'samples':[r['name'] for r in geometry],
       'completed':0,'newFirstStageCalls':0,'newConfirmationCalls':0,'reusedFirstStageCalls':0,'reusedConfirmationCalls':0,'tenMinuteReviewAt':None}
    save(args.output/'run.json',record);(args.output/'cases').mkdir()
    gpu=load('gpu',ROOT/'scripts/jasna-trt-parity.py');evaluation=load('evaluation',ROOT/'scripts/jasna-auto-detect-eval.py');resource=load('resources',ROOT/'frontend/src-tauri/src/jasna_resources.py')
    monitor=resource.ResourceMonitor(args.output/'resources').start();detector=None;report=None;started=time.perf_counter();results=[]
    try:
        monitor.set_phase('initializing');detector=gpu.InstalledTensorRtDetector(args.installation,api.mask_components);record['preprocess']=detector.smoke()
        record['engineSha256']=hashlib.sha256(detector.path.read_bytes()).hexdigest();record['kernelSha256']=hashlib.sha256(detector.fused.path.read_bytes()).hexdigest()
        for key in ('engineSha256','kernelSha256'):
            if not record[key]==old_gpu[key]==old_confirm[key]:raise ValueError('Detector engine/preprocess differs from stored baseline')
        monitor.set_phase('processing');record['status']='running'
        for row in geometry:
            image=None;new_a=new_b=reused_a=reused_b=0
            try:
                path=args.dataset/row['inputPath'];assert hashlib.sha256(path.read_bytes()).hexdigest()==row['sha256']
                stage=complete[row['sha256']]
                if stage is None:
                    with Image.open(path) as original:image=ImageOps.exif_transpose(original).convert('RGBA')
                    stage=collect_stage(image,row,detector);new_a=len(stage['calls'])
                else:reused_a=len(stage['calls'])
                whole=stage['calls'][0]['rectangle'];size=(whole[2],whole[3])
                plans=rule.small_query_windows(stage['calls'],size,stage['predictions'])
                cache=confirmation_lookup(cached_confirm.get(row['sha256']),row['sha256']);calls=[];additional=[]
                for plan in plans:
                    rect=tuple(plan['rectangle'])
                    if rect in cache:call=cache[rect];reused_b+=1
                    else:
                        if image is None:
                            with Image.open(path) as original:image=ImageOps.exif_transpose(original).convert('RGBA')
                        with image.crop(rect) as crop:local,queries=detector.detect(crop)
                        translated=[api.mark_window_edges(api.translate(p,rect),rect,size) for p in local]
                        call={'rectangle':list(rect),'predictions':translated,'queries':queries};new_b+=1
                    calls.append(call);additional.extend(call['predictions'])
                rejected=[];after=rule.append_confirmed(stage['predictions'],additional,plans,rejected=rejected)
                case={'name':row['name'],'sha256':row['sha256'],'source':source_role(row['name']),'before':stage['predictions'],'predictions':after,
                      'stage':stage,'plans':plans,'confirmationCalls':calls,'rejectedConfirmations':rejected,'newFirstStageCalls':new_a,'newConfirmationCalls':new_b,
                      'reusedFirstStageCalls':reused_a,'reusedConfirmationCalls':reused_b}
                save(args.output/'cases'/(row['sha256']+'.json'),case)
                results.append({k:v for k,v in case.items() if k not in ('stage','confirmationCalls','plans')})
                record['completed']+=1
                for key,value in [('newFirstStageCalls',new_a),('newConfirmationCalls',new_b),('reusedFirstStageCalls',reused_a),('reusedConfirmationCalls',reused_b)]:record[key]+=value
                save(args.output/'predictions.json',{'oracle':False,'rows':results});save(args.output/'run.json',record)
                print(json.dumps({'completed':record['completed'],'name':row['name'],'newA':new_a,'newB':new_b,'reusedA':reused_a,'reusedB':reused_b}),flush=True)
            finally:
                if image is not None:image.close()
        # Source provenance and GT only enter scoring after every frozen-rule prediction is persisted.
        labels={s['sha256']:s for s in json.loads((args.dataset/'truth.json').read_text(encoding='utf-8'))['samples']}
        before=[{'name':r['name'],'sha256':r['sha256'],'truth':labels[r['sha256']]['trueRectangles'],'predictions':r['before']} for r in results]
        after=[{**b,'predictions':r['predictions']} for b,r in zip(before,results)]
        a=evaluation.details(api,before);b=evaluation.details(api,after)
        preserved=all(r['predictions'][:len(r['before'])]==r['before'] for r in results)
        hits_kept=all(set(api.metrics.matched_regions(x['truth'],x['predictions'])).issubset(api.metrics.matched_regions(y['truth'],y['predictions'])) for x,y in zip(before,after))
        source_groups={}
        for role in ('gpt','claude','deepseek','grok'):
            chosen=[r for r in results if r['source']==role]
            source_groups[role]={'originalHashes':sorted({labels[r['sha256']]['sourceReferenceSha256'] for r in chosen}),
                'images':len(chosen),'positiveImages':sum(bool(labels[r['sha256']]['trueRectangles']) for r in chosen),
                'negativeImages':sum(not labels[r['sha256']]['trueRectangles'] for r in chosen)}
        counterexample=not preserved or not hits_kept or b['strictIoU03']['falsePositives']>a['strictIoU03']['falsePositives'] or b['strictIoU03']['negativeFalsePositiveImages']>0
        record.update(status='done',endedAt=now(),seconds=time.perf_counter()-started,inferenceCalls=record['newFirstStageCalls']+record['newConfirmationCalls'],
            baselinePredictionsPreserved=preserved,matchedRegionsPreserved=hits_kept,
            sourceHashesUnchanged=all(hashlib.sha256((args.dataset/r['inputPath']).read_bytes()).hexdigest()==r['sha256'] for r in geometry),
            decision='counterexample-stop' if counterexample else 'development-replay-gain' if b['strictIoU03']['truePositives']>a['strictIoU03']['truePositives'] else 'no-additional-development-gain')
        strata={kind:{phase:evaluation.details(api,[row for row in rows if ('s050' in row['name'] if kind=='half' else 'b08' in row['name'] if kind=='b08' else 'b12' in row['name'] and 's050' not in row['name'])]) for phase,rows in [('before',before),('after',after)]} for kind in ('b12','b08','half')}
        report={'run':record,'sourceGroups':source_groups,'before':a,'after':b,'strata':strata,'limits':record['independence']}
        save(args.output/'report.json',report);save(args.output/'run.json',record)
        print(json.dumps({'decision':record['decision'],'before':a['strictIoU03'],'after':b['strictIoU03'],
                         'newFirstStage':record['newFirstStageCalls'],'newConfirmation':record['newConfirmationCalls']}),flush=True)
    finally:
        failure=sys.exc_info()[1]
        if detector:detector.close()
        summary=monitor.stop('failed' if failure else 'done');summary['detectorInitializations']=summary.get('officialCalls',0);summary['officialCalls']=0
        save(args.output/'resources/resources.json',summary)
        if failure:record.update(status='failed',error=str(failure),endedAt=now())
        record['resources']=summary;save(args.output/'run.json',record)
        if report:save(args.output/'report.json',report)

if __name__=='__main__':main()
