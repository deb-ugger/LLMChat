"""One-pass small-query refinement; proposals are never accepted without v6 confirmation."""
import argparse
from datetime import datetime,timezone,timedelta
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import subprocess
import sys
import time
import uuid
from PIL import Image,ImageOps

ROOT=Path(__file__).resolve().parents[1]
SELECTED=['ref-deepseek-portrait-b08.png','ref-deepseek-full-b08.png',
          'ref-detect-deepseek-full-clean-control.png','ref-detect-grok-full-clean-control.png']
def load(name,path):
    spec=importlib.util.spec_from_file_location(name,path);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module
api=load('automatic',ROOT/'scripts/jasna-auto-detect.py')
def now():return datetime.now(timezone(timedelta(hours=8))).isoformat()
def save(path,data):
    temporary=path.with_suffix('.tmp');temporary.write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf-8');temporary.replace(path)

def small_query_windows(calls,size,confirmed):
    """Use only stored Top16 query geometry, scores and masks; no labels or target names."""
    width,height=size;queries=[]
    for call_index,call in enumerate(calls):
        x,y,_,_=call['rectangle']
        for query in call['queries']:
            if not query['selectedTop16'] or not query['maskPixels'] or query['maxScore']>.25:continue
            l,t,r,b=query['box']
            if r<=l or b<=t or max(r-l,b-t)>96:continue
            proposal={'box':[l+x,t+y,r+x,b+y],'score':query['maxScore'],
                      'class':max(range(len(query['scores'])),key=lambda label:query['scores'][label]),
                      'maskNonempty':True,'sourceCall':call_index,'sourceQuery':query['query']}
            proposal=api.mark_window_edges(proposal,call['rectangle'],size)
            if proposal['clippedAtWindowEdge']:continue
            l,t,r,b=proposal['box'];area=(r-l)*(b-t)
            def covered(other):
                a,c,d,e=other['box'];return max(0,min(r,d)-max(l,a))*max(0,min(b,e)-max(t,c))/area>=.85
            if any(covered(other) for other in confirmed):continue
            queries.append(proposal)
    queries=api.metrics.suppress(queries,.7,class_aware=False,limit=max(1,len(queries)))
    existing={tuple(call['rectangle']) for call in calls};windows={}
    for proposal in queries:
        l,t,r,b=proposal['box'];ww,hh=min(256,width),min(256,height)
        left=max(0,min(width-ww,math.floor((l+r-ww)/2)));top=max(0,min(height-hh,math.floor((t+b-hh)/2)))
        rectangle=(left,top,left+ww,top+hh)
        if rectangle in existing:continue
        windows.setdefault(rectangle,[]).append(proposal)
    return [{'rectangle':list(rectangle),'queries':hints} for rectangle,hints in windows.items()]

def covered_fraction(inner,outer):
    intersection=api.metrics.intersection_box(inner,outer)
    area=max(0,inner[2]-inner[0])*max(0,inner[3]-inner[1])
    return (intersection[2]-intersection[0])*(intersection[3]-intersection[1])/area if intersection and area else 0.

def append_confirmed(baseline,additional,plans,*,rejected=None):
    """Confirm only the proposing query in the same window; preserve all existing predictions."""
    rejected=[] if rejected is None else rejected
    queries_by_window={tuple(plan['rectangle']):plan['queries'] for plan in plans}
    eligible=[]
    for row in additional:
        if row['score']<=.25 or not row['maskNonempty']:
            rejected.append({**row,'reason':'score-or-mask'});continue
        queries=queries_by_window.get(tuple(row.get('window',[])),[])
        if not queries:
            rejected.append({**row,'reason':'missing-candidate-context'});continue
        matches=[]
        for query in queries:
            iou=api.metrics.overlap(row['box'],query['box'])
            coverage=covered_fraction(query['box'],row['box']);purity=covered_fraction(row['box'],query['box'])
            if iou>=.3 or coverage>=.5 and purity>=.3:
                matches.append({**{key:query[key] for key in ['sourceCall','sourceQuery','box','score']},
                                'iou':iou,'queryCoverage':coverage,'predictionPurity':purity})
        if not matches:
            rejected.append({**row,'reason':'unrelated-to-candidate'});continue
        eligible.append({**row,'confirmationQueries':matches})
    kept,_=api.suppress_clipped_duplicates(list(baseline)+eligible)
    kept_ids={id(row) for row in kept}
    for row in eligible:
        if id(row) not in kept_ids:rejected.append({**row,'reason':'clipped-duplicate'})
    candidates=[row for row in eligible if id(row) in kept_ids]
    fresh=api.metrics.combined_predictions(candidates);fresh_ids={id(row) for row in fresh}
    for row in candidates:
        if id(row) not in fresh_ids:rejected.append({**row,'reason':'duplicate-new'})
    unique=[]
    for row in fresh:
        if any(api.metrics.overlap(row['box'],before['box'])>.5 or covered_fraction(row['box'],before['box'])>=.85 for before in baseline):
            rejected.append({**row,'reason':'duplicate-baseline'})
        else:unique.append(row)
    fresh=unique
    return list(baseline)+fresh

def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--output',type=Path,required=True);parser.add_argument('--plan-only',action='store_true')
    parser.add_argument('--cached',type=Path,default=ROOT/'tmp/codex-jasna-trt-parity-20261201/validation')
    parser.add_argument('--dataset',type=Path,default=ROOT/'dist-portable/training-datasets/f19ebaa1-403e-559e-87cc-8483d39cf589')
    parser.add_argument('--installation',type=Path,default=Path('E:/jasna-windows-nvidia-0.12.4'))
    args=parser.parse_args();args.output=args.output.resolve();args.output.mkdir(parents=True,exist_ok=True)
    if (args.output/'plans.json').exists() or (args.output/'run.json').exists():parser.error('Choose a fresh output directory')
    previous=json.loads((args.cached/'report.json').read_text(encoding='utf-8'))
    cached={row['name']:row for row in json.loads((args.cached/'predictions.json').read_text(encoding='utf-8'))['rows']}
    assert previous['run']['status']=='done' and previous['run']['threshold']==.25
    plans={}
    for name in SELECTED:
        row=cached[name];whole=row['calls'][0]['rectangle'];size=(whole[2],whole[3])
        plans[name]=small_query_windows(row['calls'],size,row['predictions'])
    save(args.output/'plans.json',{'oracle':False,'newInferenceCalls':0,'finalThreshold':.25,'plans':plans})
    print(json.dumps({'newWindows':{name:len(value) for name,value in plans.items()}},ensure_ascii=True),flush=True)
    if args.plan_only:return
    gpu=load('gpu',ROOT/'scripts/jasna-trt-parity.py');evaluation=load('evaluation',ROOT/'scripts/jasna-auto-detect-eval.py')
    resource=load('resources',ROOT/'frontend/src-tauri/src/jasna_resources.py')
    record={'queueId':str(uuid.uuid4()),'runId':str(uuid.uuid4()),'startedAt':now(),'status':'running',
       'commit':subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip(),'oracle':False,'restorationLoaded':False,
       'baselineQueueId':previous['run']['queueId'],'baselineRunId':previous['run']['runId'],'finalThreshold':.25,
       'inferenceCalls':0,'completed':0,'samples':SELECTED,'tenMinuteReviewAt':None}
    save(args.output/'run.json',record);started=time.perf_counter();monitor=resource.ResourceMonitor(args.output/'resources').start();detector=None;report=None
    try:
        if any(plans.values()):
            monitor.set_phase('initializing');detector=gpu.InstalledTensorRtDetector(args.installation,api.mask_components);record['preprocess']=detector.smoke()
            record['engineSha256']=hashlib.sha256(detector.path.read_bytes()).hexdigest()
            record['kernelSha256']=hashlib.sha256(detector.fused.path.read_bytes()).hexdigest()
            if any(record[key]!=previous['run'][key] for key in ['engineSha256','kernelSha256']):raise RuntimeError('Detector engine or preprocess changed since the cached A/B baseline')
        monitor.set_phase('processing');predicted=[]
        for name in SELECTED:
            row=cached[name]
            # Resolve source by SHA only; no annotation rectangles are read for planning or inference.
            path=args.dataset/'images'/(row['sha256']+'.png')
            assert hashlib.sha256(path.read_bytes()).hexdigest()==row['sha256']
            additional=[];calls=[]
            if plans[name]:
                with Image.open(path) as source:image=ImageOps.exif_transpose(source).convert('RGBA')
                for plan in plans[name]:
                    rectangle=plan['rectangle']
                    with image.crop(tuple(rectangle)) as crop:local,queries=detector.detect(crop)
                    translated=[api.mark_window_edges(api.translate(p,rectangle),rectangle,image.size) for p in local]
                    additional.extend(translated);calls.append({'rectangle':rectangle,'predictions':translated,'queries':queries});record['inferenceCalls']+=1
            rejected=[];after=append_confirmed(row['predictions'],additional,plans[name],rejected=rejected)
            predicted.append({'name':name,'sha256':row['sha256'],'before':row['predictions'],'predictions':after,'calls':calls,'rejectedConfirmations':rejected})
            record['completed']+=1;save(args.output/'predictions.json',{'oracle':False,'rows':predicted});save(args.output/'run.json',record)
            print(json.dumps({'completed':record['completed'],'name':name,'newCalls':len(calls),'newPredictions':len(after)-len(row['predictions'])}),flush=True)
        # Labels only score already stored A/B predictions, never choose or filter inference inputs.
        truth={row['name']:row['truth'] for row in previous['trt']['rows']}
        before=[{'name':r['name'],'truth':truth[r['name']],'predictions':r['before']} for r in predicted]
        after=[{'name':r['name'],'truth':truth[r['name']],'predictions':r['predictions']} for r in predicted]
        a=evaluation.details(api,before);b=evaluation.details(api,after)
        preserved=all(r['predictions'][:len(r['before'])]==r['before'] for r in predicted)
        matched_preserved=all(set(api.metrics.matched_regions(x['truth'],x['predictions'])).issubset(api.metrics.matched_regions(y['truth'],y['predictions'])) for x,y in zip(before,after))
        improved=b['strictIoU03']['truePositives']>a['strictIoU03']['truePositives']
        no_extra=(b['strictIoU03']['falsePositives']<=a['strictIoU03']['falsePositives']
                  and b['strictIoU03']['negativeFalsePositiveImages']<=a['strictIoU03']['negativeFalsePositiveImages'])
        intact=all(hashlib.sha256((args.dataset/'images'/(cached[n]['sha256']+'.png')).read_bytes()).hexdigest()==cached[n]['sha256'] for n in SELECTED)
        record.update(status='done',endedAt=now(),seconds=time.perf_counter()-started,baselinePredictionsPreserved=preserved,sourceHashesUnchanged=intact,
                      matchedRegionsPreserved=matched_preserved,hypothesis='supported-on-minimal-subset' if improved and no_extra and preserved and matched_preserved else 'not-supported')
        report={'run':record,'before':a,'after':b,'limits':'Only four safe representative images; final threshold0.25, no GT-generated windows, no restoration, no default product changes.'}
        save(args.output/'report.json',report);save(args.output/'run.json',record)
        print(json.dumps({'hypothesis':record['hypothesis'],'before':a['strictIoU03'],'after':b['strictIoU03']}),flush=True)
    finally:
        failure=sys.exc_info()[1]
        if detector:detector.close()
        summary=monitor.stop('failed' if failure else 'done');summary['detectorInitializations']=summary.get('officialCalls',0);summary['officialCalls']=0
        save(args.output/'resources/resources.json',summary)
        if failure:record.update(status='failed',error=str(failure),endedAt=now())
        record['resources']=summary;save(args.output/'run.json',record)
        if report:save(args.output/'report.json',report)

if __name__=='__main__':main()
