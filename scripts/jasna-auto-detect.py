"""Experimental detection-only automatic windows. No annotations or restoration input."""
import argparse
import importlib.util
import json
from pathlib import Path
import time

import cv2
import numpy as np
from PIL import Image,ImageOps

ROOT=Path(__file__).resolve().parents[1]
def load(name,path):
    spec=importlib.util.spec_from_file_location(name,path);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module
metrics=load('jasna_detection_metrics',ROOT/'scripts/jasna-detect-eval.py')
worker=load('jasna_grid_worker',ROOT/'frontend/src-tauri/src/scheme_test.py')

def windows_for_bounds(bounds,size,minimum=256):
    """Keep source pixels, cover a proposed extent with windows no larger than512."""
    width,height=size;l,t,r,b=bounds
    crop_w=min(width,max(minimum,r-l));crop_h=min(height,max(minimum,b-t))
    l=max(0,min(width-crop_w,(l+r-crop_w)//2));t=max(0,min(height-crop_h,(t+b-crop_h)//2))
    local=worker.jasna_preprocess_rectangles((crop_w,crop_h),{'mode':'tiles','tileSize':512,'overlap':128},[])
    return [(l+x,t+y,l+right,t+bottom) for x,y,right,bottom in local]

def automatic_windows(image):
    """Candidates depend solely on RGB/alpha and image dimensions, never GT."""
    width,height=image.size;windows={}
    def add(rect,source):
        windows.setdefault(tuple(rect),set()).add(source)
    for l,t,r,b in worker.jasna_grid_candidates(image):
        for rect in windows_for_bounds((max(0,l-96),max(0,t-96),min(width,r+96),min(height,b+96)),image.size):add(rect,'grid')
    for rect in windows_for_bounds((0,0,width,height),image.size):add(rect,'tiles512')
    return [{'rectangle':list(rect),'sources':sorted(sources)} for rect,sources in windows.items()]

def mask_components(logits,size,box):
    """Diagnostic connected boxes; retain substantial binary-mask islands within query bbox."""
    width,height=size;hm,wm=logits.shape
    binary=(logits>0).astype(np.uint8)
    l=max(0,min(wm,int(np.floor(box[0]*wm/width))));r=max(0,min(wm,int(np.ceil(box[2]*wm/width))))
    t=max(0,min(hm,int(np.floor(box[1]*hm/height))));b=max(0,min(hm,int(np.ceil(box[3]*hm/height))))
    clipped=np.zeros_like(binary);clipped[t:b,l:r]=binary[t:b,l:r]
    total=int(clipped.sum());count,labels,stats,_=cv2.connectedComponentsWithStats(clipped,8)
    parts=[]
    for x,y,w,h,area in stats[1:]:
        if int(area)<max(4,total*.05):continue
        parts.append({'box':[float(x*width/wm),float(y*height/hm),float((x+w)*width/wm),float((y+h)*height/hm)],'maskPixels':int(area)})
    return parts

def translate(prediction,rect):
    l,t,_,_=rect;x,y,r,b=prediction['box']
    result={**prediction,'box':[x+l,y+t,r+l,b+t]}
    if 'components' in result:result['components']=[{**part,'box':[part['box'][0]+l,part['box'][1]+t,part['box'][2]+l,part['box'][3]+t]} for part in result['components']]
    return result

def split_predictions(predictions,whole):
    """Ablation only: replace multi-island query boxes, without reading any true boxes."""
    refined=[];parents=[]
    for prediction in predictions:
        parts=prediction.get('components',[])
        if len(parts)<2:refined.append(prediction);continue
        parents.append(prediction['box'])
        refined.extend({**prediction,'box':part['box'],'parentBox':prediction['box'],'maskPixels':part['maskPixels'],'components':[]} for part in parts)
    # Remove a cached whole-image copy of the same parent, not unrelated successful detections.
    remaining=[row for row in whole if not any(metrics.overlap(row['box'],box)>.5 for box in parents)]
    return metrics.combined_predictions(remaining+refined)

def mark_window_edges(prediction,rectangle,size):
    l,t,r,b=rectangle;width,height=size;x,y,right,bottom=prediction['box']
    clipped=any(internal and abs(edge-value)<=2 for internal,edge,value in
        [(l>0,l,x),(t>0,t,y),(r<width,r,right),(b<height,b,bottom)])
    return {**prediction,'window':list(rectangle),'clippedAtWindowEdge':clipped}

def suppress_clipped_duplicates(predictions):
    """Discard low-score crop fragments only when a non-clipped same-class box covers them."""
    kept=[];removed=[]
    for row in predictions:
        support=None;l,t,r,b=row['box'];area=max(0,r-l)*max(0,b-t)
        if row.get('clippedAtWindowEdge') and area:
            for other in predictions:
                if other.get('clippedAtWindowEdge') or other['class']!=row['class'] or other['score']<row['score']+.1:continue
                x,y,right,bottom=other['box']
                fraction=max(0,min(r,right)-max(l,x))*max(0,min(b,bottom)-max(t,y))/area
                if fraction>=.85:support={'box':other['box'],'score':other['score'],'fraction':fraction};break
        if support:removed.append({**row,'supportedBy':support})
        else:kept.append(row)
    return kept,removed

def detect_automatic(image,detector,whole=None,on_window=None):
    started=time.perf_counter();calls=int(whole is None);whole=detector.detect(image) if whole is None else whole
    plans=automatic_windows(image);grid=[];tiles=[];all_predictions=[]
    for index,plan in enumerate(plans):
        rect=plan['rectangle']
        if rect==[0,0,*image.size]:predictions=whole;plan['reusedWhole']=True
        else:
            with image.crop(tuple(rect)) as crop:predictions=[mark_window_edges(translate(row,rect),rect,image.size) for row in detector.detect(crop)]
            calls+=1;all_predictions.extend(predictions)
        plan['predictions']=predictions
        if 'grid' in plan['sources']:grid.extend(predictions)
        if 'tiles512' in plan['sources']:tiles.extend(predictions)
        if on_window:on_window(index+1,len(plans),rect)
    raw=metrics.combined_predictions(whole+all_predictions);filtered,removed=suppress_clipped_duplicates(raw)
    return {'whole':whole,'grid':metrics.combined_predictions(grid),'tiles512':metrics.combined_predictions(tiles),
            'rawPredictions':raw,'predictions':filtered,'suppressedClipped':removed,
            'componentPredictions':split_predictions(all_predictions,whole),
            'windows':plans,'inferenceCalls':calls,'seconds':time.perf_counter()-started}

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('images',nargs='+',type=Path);parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--model-directory',type=Path,default=Path('E:/jasna-windows-nvidia-0.12.4/model_weights'))
    parser.add_argument('--threads',type=int,default=4)
    args=parser.parse_args()
    if args.output.exists():parser.error('Choose a fresh output path')
    detector=metrics.Detector('rfdetr-v6',args.model_directory,.25,args.threads,component_decoder=mask_components)
    rows=[]
    for path in args.images:
        with Image.open(path) as source:image=ImageOps.exif_transpose(source).convert('RGBA')
        result=detect_automatic(image,detector);rows.append({'input':str(path),**result});print(json.dumps({'input':str(path),'confirmed':len(result['predictions'])}),flush=True)
    args.output.parent.mkdir(parents=True,exist_ok=True);args.output.write_text(json.dumps({'oracle':False,'restorationLoaded':False,'threshold':.25,'rows':rows},ensure_ascii=False,indent=2),encoding='utf-8')

if __name__=='__main__':main()
