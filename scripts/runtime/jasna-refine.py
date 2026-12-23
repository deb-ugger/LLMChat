import importlib.util
import math
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]

def load(name,path):
    spec=importlib.util.spec_from_file_location(name,path);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module

api=load('automatic',ROOT/'scripts/jasna-auto-detect.py')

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
