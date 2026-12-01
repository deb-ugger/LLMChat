"""Regression of known association defects using saved FP16 outputs; not independent accuracy."""
import argparse
from datetime import datetime,timezone,timedelta
import importlib.util
import json
from pathlib import Path
import subprocess

ROOT=Path(__file__).resolve().parents[1]
def load(name,path):
    spec=importlib.util.spec_from_file_location(name,path);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module
def save(path,data):path.write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf-8')
def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--output',required=True,type=Path)
    args=parser.parse_args();args.output=args.output.resolve();args.output.mkdir(parents=True,exist_ok=True)
    if (args.output/'report.json').exists():parser.error('Choose a fresh output directory')
    rule=load('rule',ROOT/'scripts/jasna-query-refine.py');evaluation=load('evaluation',ROOT/'scripts/jasna-auto-detect-eval.py')
    hold=ROOT/'tmp/codex-jasna-query-holdout-20261201/validation';mini=ROOT/'tmp/codex-jasna-query-refine-20261201/validation'
    cases={}
    for path in sorted((hold/'cases').glob('*.json')):
        row=json.loads(path.read_text(encoding='utf-8'))
        cases[row['sha256']]={'name':row['name'],'sha256':row['sha256'],'before':row['before'],'oldAfter':row['predictions'],
            'plans':row['plans'],'calls':row['confirmationCalls'],'sourceFile':str(path)}
    plans=json.loads((mini/'plans.json').read_text(encoding='utf-8'))['plans']
    for row in json.loads((mini/'predictions.json').read_text(encoding='utf-8'))['rows']:
        if row['sha256'] not in cases:
            cases[row['sha256']]={'name':row['name'],'sha256':row['sha256'],'before':row['before'],'oldAfter':row['predictions'],
                'plans':plans[row['name']],'calls':row['calls'],'sourceFile':str(mini/'predictions.json')}
    assert len(cases)==22
    results=[]
    for row in cases.values():
        additional=[p for call in row['calls'] for p in call['predictions']];rejected=[]
        after=rule.append_confirmed(row['before'],additional,row['plans'],rejected=rejected)
        assert after[:len(row['before'])]==row['before']
        results.append({**row,'predictions':after,'rejectedConfirmations':rejected})
    save(args.output/'predictions.json',{'newInferenceCalls':0,'sourceImagesOpened':0,'independentEvaluation':False,'rows':results})
    # GT only scores saved results, and does not enter association or duplicate rejection.
    labels={}
    for directory in (hold,mini):
        for row in json.loads((directory/'report.json').read_text(encoding='utf-8'))['after']['rows']:
            labels[row['name']]=row['truth']
    methods={}
    for label,key in [('baseline','before'),('previousRule','oldAfter'),('fixedRule','predictions')]:
        rows=[{'name':r['name'],'sha256':r['sha256'],'truth':labels[r['name']],'predictions':r[key]} for r in results]
        methods[label]=evaluation.details(rule.api,rows)
    for row in results:
        old=set(rule.api.metrics.matched_regions(labels[row['name']],row['oldAfter']))
        new=set(rule.api.metrics.matched_regions(labels[row['name']],row['predictions']))
        assert old.issubset(new),'Existing matched region lost: '+row['name']
    bad=json.loads((hold.parent/'counterexamples.json').read_text(encoding='utf-8'))['rows'];dispositions=[]
    core=lambda p:(tuple(p['box']),p['score'],tuple(p['window']))
    for counter in bad:
        row=next(r for r in results if r['name']==counter['name']);old=counter['prediction']
        assert not any(core(p)==core(old) for p in row['predictions'] if 'window' in p)
        rejection=next(p for p in row['rejectedConfirmations'] if core(p)==core(old))
        assert rejection['reason']=='unrelated-to-candidate'
        dispositions.append({'name':row['name'],'box':old['box'],'reason':rejection['reason']})
    target=next(r for r in results if r['name']=='ref-deepseek-portrait-b08.png')
    assert any(p.get('confirmationQueries') for p in target['predictions'][len(target['before']):])
    fixed=methods['fixedRule']['strictIoU03'];previous=methods['previousRule']['strictIoU03']
    assert fixed['truePositives']==previous['truePositives']==14 and fixed['truthRegions']==28
    assert previous['falsePositives']==4 and fixed['falsePositives']==0 and fixed['negativeFalsePositiveImages']==0 and fixed['negativeImages']==8
    report={'checkedAt':datetime.now(timezone(timedelta(hours=8))).isoformat(),
        'commit':subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip(),
        'mode':'known-defect cached FP16 regression, not independent recognition validation','newInferenceCalls':0,'sourceImagesOpened':0,
        'images':22,'methods':methods,'counterexamplesRejected':dispositions,'baselinePredictionsPreserved':True,'previousMatchedRegionsPreserved':True,
        'smallAccessoryGainRetained':True,'passed':True}
    save(args.output/'report.json',report)
    lines=['# 新检测框与候选关联：缺陷回归','',
        '22张真实FP16缓存：14张有码变体、28个框、8张无码对照；使用已知开发反例，不能作为新来源识别效果验证。',
        '新推理0次、源图片读取0次；旧输出保留，标签只在输出落盘后评分。','',
        '| 流程 | 严格匹配 | 框覆盖 | 额外预测 | 无码误报 |','|---|---:|---:|---:|---:|']
    for label,value in methods.items():
        stats=value['strictIoU03'];lines.append(f'| {label} | {stats["truePositives"]}/{stats["truthRegions"]} | {value["coverage"]["coveredRegions"]}/{stats["truthRegions"]} | {stats["falsePositives"]} | {stats["negativeFalsePositiveImages"]}/{stats["negativeImages"]} |')
    lines+=['','- 4个已知上下文重复框全部因与原候选无关被拒绝；不是用GT按结果删框。',
        '- 新框只关联同一窗口的提名query，记录sourceCall/sourceQuery、IoU、候选覆盖和预测纯度。',
        '- 既有裁边重复过滤仅用于新增框，原有框始终原样保留；已覆盖区域不再次追加。',
        '- DeepSeek小发饰的有效补回保留，全部旧匹配保留，无码误报0/8。半强度识别能力未因此解决。']
    (args.output/'summary.md').write_text('\n'.join(lines)+'\n',encoding='utf-8');print('\n'.join(lines))

if __name__=='__main__':main()
