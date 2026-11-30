"""Score automatic-window detection on the safe32 fixtures; GT is used only after inference."""
import argparse
from datetime import datetime,timezone,timedelta
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import time
import uuid
from PIL import Image,ImageOps

ROOT=Path(__file__).resolve().parents[1]
def now():return datetime.now(timezone(timedelta(hours=8))).isoformat()
def load(name,path):
    spec=importlib.util.spec_from_file_location(name,path);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module
def save(path,data):
    temporary=path.with_suffix('.tmp');temporary.write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf-8');temporary.replace(path)
def details(api,rows):
    no_overlap=overlapping_unmatched=0;merged=[];misses=[]
    for row in rows:
        predictions=[p for p in row['predictions'] if p['maskNonempty']];matched=set(api.metrics.matched_regions(row['truth'],predictions))
        for index,box in enumerate(row['truth']):
            if index in matched:continue
            best=max((api.metrics.overlap(box,p['box']) for p in predictions),default=0)
            no_overlap+=int(best==0);overlapping_unmatched+=int(best>0)
            misses.append({'name':row['name'],'region':index,'maximumIoU':best,'zeroOverlap':best==0})
        for prediction in predictions:
            indices=[i for i,box in enumerate(row['truth']) if api.metrics.overlap(box,prediction['box'])>0]
            if len(indices)>1:merged.append({'name':row['name'],'box':prediction['box'],'truthIndices':indices})
    return {'strictIoU03':api.metrics.summarize(rows),'coverage':api.metrics.region_box_coverage(rows),
            'zeroOverlapRegions':no_overlap,'overlappingUnmatchedRegions':overlapping_unmatched,'mergedOutputBoxes':merged,'unmatched':misses,'rows':rows}

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--dataset',type=Path,default=ROOT/'dist-portable/training-datasets/f19ebaa1-403e-559e-87cc-8483d39cf589')
    parser.add_argument('--baseline',type=Path,default=ROOT/'tmp/codex-jasna-clarity-20261201/detection.json')
    parser.add_argument('--model-directory',type=Path,default=Path('E:/jasna-windows-nvidia-0.12.4/model_weights'))
    args=parser.parse_args()
    if (args.output/'run.json').exists():parser.error('Choose a fresh run directory')
    args.output.mkdir(parents=True,exist_ok=True)
    api=load('auto_detector',ROOT/'scripts/jasna-auto-detect.py')
    samples=json.loads((args.dataset/'truth.json').read_text(encoding='utf-8'))['samples']
    baseline=json.loads(args.baseline.read_text(encoding='utf-8'));cached={row['sha256']:row['predictions'] for row in baseline['rows']['whole']['rows']}
    assert len(samples)==32 and len(cached)==32 and {s['sha256'] for s in samples}==set(cached)
    assert baseline['threshold']==.25 and 'CPU FP32' in baseline['runtime']
    record={'queueId':str(uuid.uuid4()),'runId':str(uuid.uuid4()),'startedAt':now(),'status':'initializing',
        'commit':subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip(),
        'model':'official rfdetr-v6','threshold':.25,'runtime':'ONNX Runtime CPU FP32','restorationLoaded':False,'oracle':False,
        'baselineReused':str(args.baseline),'tenMinuteReviewAt':None,'inferenceCalls':0,'completedImages':0,'totalImages':32}
    save(args.output/'run.json',record);started=time.perf_counter()
    detector=api.metrics.Detector('rfdetr-v6',args.model_directory,.25,4,component_decoder=api.mask_components)
    predictions=[];record['status']='running'
    for sample in samples:
        path=args.dataset/sample['inputPath'];assert hashlib.sha256(path.read_bytes()).hexdigest()==sample['sha256']
        with Image.open(path) as source:image=ImageOps.exif_transpose(source).convert('RGBA')
        def progress(current,total,rectangle):
            record['current']={'name':sample['name'],'window':current,'windows':total,'rectangle':rectangle}
            if not record['tenMinuteReviewAt'] and time.perf_counter()-started>=600:record['tenMinuteReviewAt']=now()
            save(args.output/'run.json',record)
        # Only pixels and cached model predictions enter the candidate/confirmation function.
        result=api.detect_automatic(image,detector,cached[sample['sha256']],progress)
        predictions.append({'name':sample['name'],'sha256':sample['sha256'],'inputPath':sample['inputPath'],**result})
        record['completedImages']+=1;record['inferenceCalls']+=result['inferenceCalls']
        save(args.output/'predictions.json',{'oracle':False,'rows':predictions})
        save(args.output/'run.json',record);print(json.dumps({'completed':record['completedImages'],'name':sample['name'],'calls':result['inferenceCalls']},ensure_ascii=True),flush=True)
    # Labels are attached solely for scoring after every prediction has been persisted without GT.
    truth={sample['sha256']:sample['trueRectangles'] for sample in samples}
    methods={}
    for method,key in [('whole','whole'),('autoGrid','grid'),('autoTiles512','tiles512'),('autoUnion','rawPredictions'),('autoEdgeFiltered','predictions'),('autoComponents','componentPredictions')]:
        rows=[{'name':row['name'],'sha256':row['sha256'],'truth':truth[row['sha256']],'predictions':row[key]} for row in predictions]
        methods[method]=details(api,rows)
    assert methods['whole']['strictIoU03']==baseline['rows']['whole']['strictIoU03']
    intact=all(hashlib.sha256((args.dataset/sample['inputPath']).read_bytes()).hexdigest()==sample['sha256'] for sample in samples)
    record.update(status='done',endedAt=now(),seconds=time.perf_counter()-started,sourceHashesUnchanged=intact)
    report={'run':record,'methods':methods,'limits':'All windows are automatic, no GT candidate selection. CPU FP32 is not deployed TensorRT FP16. Component boxes are diagnostics, not per-pixel segmentation scores.'}
    save(args.output/'report.json',report);save(args.output/'run.json',record)
    for method,result in methods.items():print(json.dumps({'method':method,'strict':result['strictIoU03'],'covered':result['coverage']['coveredRegions'],
        'zeroOverlap':result['zeroOverlapRegions'],'unmatchedOverlapping':result['overlappingUnmatchedRegions']},ensure_ascii=True),flush=True)

if __name__=='__main__':main()
