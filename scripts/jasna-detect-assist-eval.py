"""Detection-only diagnostics for existing grid proposals and small-context TTA.

Transforms are temporary detector inputs; source fixtures and restoration inputs
are never changed. Known-region TTA is an oracle diagnostic, grid proposals are not.
"""
import argparse
import importlib.util
import json
import time
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageOps


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    return module


def add_core_comparisons(api, report, selected, baseline=None):
    def metrics(rows):
        return {'strictIoU03':api.summarize(rows),'regionBoxCoverage':api.region_box_coverage(rows)}
    report['coreSubset'] = {name:metrics([row for row in value['rows'] if row['sha256'] in selected])
                            for name,value in report['methods'].items()}
    if baseline is not None:
        candidates = {row['sha256']:row for row in report['methods']['gridConfirmed256']['rows']}
        report['recordedPredictionUnions'] = {}
        for model,mode in (('rfdetr-v6','whole'),('rfdetr-v6','regions512'),('lada-yolo-v4','whole')):
            rows = baseline['results'][model]['modes'][mode]['rows']
            if {row['sha256'] for row in rows}!=selected:raise ValueError('Baseline samples do not match the core subset')
            merged = [{**row,'predictions':api.combined_predictions(row['predictions']+candidates[row['sha256']]['predictions'])} for row in rows]
            report['recordedPredictionUnions'][model+'-'+mode] = {'baseline':metrics(rows),'union':metrics(merged),'rows':merged}


def main():
    root = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=root/'tmp/codex-jasna-small-region-assist-20261130')
    parser.add_argument('--dataset', type=Path, default=root/'dist-portable/training-datasets/f19ebaa1-403e-559e-87cc-8483d39cf589')
    parser.add_argument('--model-directory', type=Path, default=Path('E:/jasna-windows-nvidia-0.12.4/model_weights'))
    parser.add_argument('--baseline-report', type=Path, help='Optional recorded predictions on the identical 16 core samples')
    args = parser.parse_args()
    if (args.output/'report.json').exists():parser.error('Choose a fresh report directory')
    api = load('detect_eval', root/'scripts/jasna-detect-eval.py')
    worker = load('worker', root/'frontend/src-tauri/src/scheme_test.py')
    grid = json.loads((args.output/'grid-proposals.json').read_text(encoding='utf-8'))['rows']
    truth = json.loads((args.dataset/'truth.json').read_text(encoding='utf-8'))['samples']
    by_name = {sample['name']:sample for sample in truth}
    detector = api.Detector('rfdetr-v6', args.model_directory, .25, 4)
    methods = {name:[] for name in ('gridRaw','gridConfirmed256','small256','small256Flip','small256Clahe')}
    started = time.perf_counter()
    for index, row in enumerate(grid):
        sample = by_name[row['name']]
        with Image.open(args.dataset/sample['inputPath']) as image:original = image.convert('RGB')
        methods['gridRaw'].append(row)
        confirmed = []
        for proposal in row['predictions']:
            rect = worker.jasna_preprocess_rectangles(original.size,{'mode':'regions','minimumSize':256,'padding':96},[proposal['box']])[0]
            l,t,r,b = rect
            for prediction in detector.detect(original.crop(rect)):
                x1,y1,x2,y2 = prediction['box']
                confirmed.append({**prediction,'box':[x1+l,y1+t,x2+l,y2+t]})
        methods['gridConfirmed256'].append({**row,'predictions':api.combined_predictions(confirmed)})
        boxes = sample.get('controlProbeBoxes') or sample['trueRectangles']
        small_indices = [i for i,box in enumerate(boxes) if max(box[2]-box[0],box[3]-box[1])<=96]
        # Keep all true regions when scoring: nearby correctly detected faces are not false positives.
        if small_indices:
            predictions = {name:[] for name in ('small256','small256Flip','small256Clahe')}
            for region in small_indices:
                rect = worker.jasna_preprocess_rectangles(original.size,{'mode':'regions','minimumSize':256,'padding':96},[boxes[region]])[0]
                l,t,r,b = rect;crop = original.crop(rect)
                lab = cv2.cvtColor(np.asarray(crop),cv2.COLOR_RGB2LAB)
                lab[:,:,0] = cv2.createCLAHE(clipLimit=2.,tileGridSize=(8,8)).apply(lab[:,:,0])
                enhanced = Image.fromarray(cv2.cvtColor(lab,cv2.COLOR_LAB2RGB))
                for name,picture in (('small256',crop),('small256Flip',ImageOps.mirror(crop)),('small256Clahe',enhanced)):
                    for prediction in detector.detect(picture):
                        x1,y1,x2,y2 = prediction['box']
                        if name=='small256Flip':x1,x2 = picture.width-x2,picture.width-x1
                        predictions[name].append({**prediction,'box':[x1+l,y1+t,x2+l,y2+t]})
            for name,values in predictions.items():
                methods[name].append({**row,'smallTruthIndices':small_indices if sample['trueRectangles'] else [],'predictions':api.combined_predictions(values)})
        print(json.dumps({'image':index+1,'total':len(grid),'name':row['name']}),flush=True)
        (args.output/'state.json').write_text(json.dumps({'state':'running','current':index+1,'total':len(grid)}),encoding='utf-8')
    for name,addition in (('small256PlusFlip','small256Flip'),('small256PlusClahe','small256Clahe')):
        methods[name] = [{**base,'predictions':api.combined_predictions(base['predictions']+extra['predictions'])}
                         for base,extra in zip(methods['small256'],methods[addition])]
    report = {'protocol':{'model':'official rfdetr-v6','threshold':.25,'runtime':'ONNX Runtime CPU FP32',
              'restorationLoaded':False,'sourcesModified':False,'small256':'Known region crops, longest side <=96; not unassisted recall',
              'gridConfirmed256':'Actual app grid proposals, no truth-selected crops; all model predictions retained',
              'contrast':'LAB luminance CLAHE, clipLimit=2, 8x8 tiles; temporary detection copies only'},'seconds':time.perf_counter()-started,'methods':{}}
    for name,rows in methods.items():
        value = {'strictIoU03':api.summarize(rows),'regionBoxCoverage':api.region_box_coverage(rows),'rows':rows}
        if name.startswith('small'):
            covered = api.region_box_coverage(rows)['rows'];hits = strict = total = 0
            for row,coverage in zip(rows,covered):
                matching = api.matched_regions(row['truth'],[p for p in row['predictions'] if p['maskNonempty']])
                for i in row['smallTruthIndices']:
                    total += 1;hits += coverage['fractions'][i]>=.5;strict += i in matching
            value['smallTargets'] = {'strictMatches':strict,'coveredRegions':hits,'truthRegions':total}
        report['methods'][name] = value
        api.draw_preview(args.output/(name+'.png'),rows,args.dataset)
    selected = set(json.loads((args.dataset/'subsets.json').read_text(encoding='utf-8'))['detection'])
    baseline = json.loads(args.baseline_report.read_text(encoding='utf-8')) if args.baseline_report else None
    add_core_comparisons(api,report,selected,baseline)
    (args.output/'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    (args.output/'state.json').write_text(json.dumps({'state':'done','seconds':report['seconds']}),encoding='utf-8')
    print(json.dumps({name:{key:value for key,value in row.items() if key not in ('rows','regionBoxCoverage')} for name,row in report['methods'].items()}),flush=True)


if __name__=='__main__':main()
