"""Fresh app run of the supplied-mask three-stage workflow, not unassisted recall."""
import argparse
from datetime import datetime,timezone,timedelta
import hashlib
import json
from pathlib import Path
import subprocess
import time
import uuid
from PIL import Image
import numpy as np

ROOT=Path(__file__).resolve().parents[1]
def now():return datetime.now(timezone(timedelta(hours=8))).isoformat()
def save(path,value):path.write_text(json.dumps(value,ensure_ascii=False,indent=2),encoding='utf-8')
def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args();args.output=args.output.resolve();args.output.mkdir(parents=True,exist_ok=True)
    if (args.output/'run.json').exists():parser.error('Choose a fresh output directory')
    dataset=ROOT/'dist-portable/training-datasets/f19ebaa1-403e-559e-87cc-8483d39cf589'
    samples=json.loads((dataset/'truth.json').read_text(encoding='utf-8'))['samples'];positive=[s for s in samples if s['trueRectangles']];negative=[s for s in samples if not s['trueRectangles']]
    assert len(positive)==24 and sum(len(s['trueRectangles']) for s in positive)==48 and len(negative)==8
    program=ROOT/'dist-portable/llmchat.exe';record={'queueId':str(uuid.uuid4()),'runId':str(uuid.uuid4()),'startedAt':now(),'status':'running',
       'program':str(program),'origin':'portable-Rust-command-embedded-worker','providedMaskWorkflow':True,'unassistedRecall':False,
       'positiveImages':24,'suppliedTargets':48,'mosaicBlockSize':8,'expansion':16,'threshold':.25,'recognitionCriterion':'accepted-target-segmentation-intersection','tenMinuteReviewAt':None}
    save(args.output/'run.json',record);started=time.perf_counter()
    def run_group(name,selected,with_masks):
        folder=args.output/name;folder.mkdir()
        profile={'engine':'jasna','operation':'batch','detectionMode':'mask-detect','queryRefine':False,
            'steps':35,'strength':.4,'seed':111,'model':'basicvsrpp','secondary':'none',
            'executable':'E:/jasna-windows-nvidia-0.12.4/jasna.exe','python':'D:/anaconda3/envs/llmchat-schemes-py313/python.exe',
            'stateDirectory':str(folder/'state'),'outputDirectory':str(folder/'previews'),'sameAsInput':False,
            'fileConflict':'overwrite','outdatedProgress':'start_over','promptId':str(uuid.uuid4()),
            'preprocess':{'mode':'none','mosaicBlockSize':8,'mosaicRetryExpansion':16},
            'cli':{'--detection-model':'rfdetr-v6','--detection-score-threshold':'.25','--sd15-variants':'1','--fp16':True,'--output-pattern':'{original}_mask-status.png'},
            'jobs':[{'id':s['sha256'],'input':str(dataset/s['inputPath']),'imageRegions':s['trueRectangles'] if with_masks else []} for s in selected]}
        save(folder/'input.json',profile)
        with (folder/'stdout.log').open('w',encoding='utf-8') as stdout,(folder/'stderr.log').open('w',encoding='utf-8') as stderr:
            process=subprocess.run([str(program),'--jasna-detection-test',str(folder/'input.json'),str(folder/'program-result.json')],
              cwd=program.parent,stdin=subprocess.DEVNULL,stdout=stdout,stderr=stderr,creationflags=0x08000000,timeout=300)
        result=json.loads((folder/'program-result.json').read_text(encoding='utf-8'))
        if process.returncode or not result.get('ok'):raise RuntimeError(result.get('error','Application mask workflow failed'))
        return {r['id']:r for r in result['result']['items']},result['result'].get('resources')
    for sample in samples:assert hashlib.sha256((dataset/sample['inputPath']).read_bytes()).hexdigest()==sample['sha256']
    outcomes,resources=run_group('positive',positive,True)
    targets=[];calls=alpha_changes=0
    for sample in positive:
        result=outcomes[sample['sha256']]
        if result.get('error'):raise RuntimeError(sample['name']+': '+result['error'])
        report=json.loads(Path(result['detection']['reportPath']).read_text(encoding='utf-8'))
        assert report['maskGuided'] and report['usesProvidedRegions'] and report['threshold']==.25 and report['recognitionCriterion']=='accepted-target-segmentation-intersection'
        assert len(report['targets'])==len(sample['trueRectangles']);calls+=report['inferenceCalls']
        for target in report['targets']:
            stages=[a['stage'] for a in target['attempts']]
            assert stages==list(('original','remosaic','expanded')[:len(stages)]) and len(stages)<=3
            assert all(a['matched'] is False for a in target['attempts'][:-1])
            assert all(a['maskCoverage']>0 for a in target['attempts'] if a['matched'])
            targets.append({'name':sample['name'],'kind':'half' if sample['strength']<1 else 'b08' if sample['blockSize']==8 else 'b12',**target})
        with Image.open(dataset/sample['inputPath']) as source,Image.open(result['path']) as preview:
            alpha_changes+=int(np.sum(np.asarray(source.convert('RGBA'))[:,:,3]!=np.asarray(preview.convert('RGBA'))[:,:,3]))
    controls,control_resources=run_group('no-target-controls',negative,False)
    assert len(controls)==8 and all('需要已有蒙版' in r.get('error','') for r in controls.values())
    assert not list((args.output/'no-target-controls/state/detections').glob('*.json'))
    counts={stage:sum(t['resolvedStage']==stage for t in targets) for stage in ('original','remosaic','expanded')};counts['unresolved']=sum(not t['matched'] for t in targets)
    localization_review=sum(t.get('localizationNeedsReview',False) for t in targets)
    intact=all(hashlib.sha256((dataset/s['inputPath']).read_bytes()).hexdigest()==s['sha256'] for s in samples)
    assert intact and alpha_changes==0
    record.update(status='done',endedAt=now(),seconds=time.perf_counter()-started,inferenceCalls=calls,stageCounts=counts,localizationReview=localization_review,
                  sourceHashesUnchanged=intact,previewAlphaChangedPixels=alpha_changes,noTargetControlsRejected=8,resources=resources)
    save(args.output/'run.json',record)
    report={'run':record,'targets':targets,'controls':controls,'controlResources':control_resources,
      'limits':'Provided masks intentionally select targets. Remosaicked/expanded hits are transformed-input target coverage, not original-image automatic recall or repair quality. Existing4 original sources, correlated variants.'}
    save(args.output/'report.json',report)
    lines=['# 蒙版优先三阶段：程序真实检测','',f'队列 `{record["queueId"]}`；运行 `{record["runId"]}`。',
      f'启动 {record["startedAt"]}，结束 {record["endedAt"]}，{record["seconds"]:.2f}秒；{calls}次新GPU检测。',
      '24张非露骨图、48个用户提供蒙版；8px像素块、未命中才外扩16px，仅三阶段。有效检测框和实际分割须与本目标对应；覆盖和IoU另作定位复核，不使用重绘像素变化或高覆盖门槛代替识别。',
      '', '| 阶段 | 本阶段首次命中目标 |','|---|---:|',f'| 原图检测 | {counts["original"]} |',f'| 原蒙版重新打码 | {counts["remosaic"]} |',f'| 外扩打码 | {counts["expanded"]} |',f'| 仍未命中、待复核 | {counts["unresolved"]} |',
      '', f'已识别目标中，分割覆盖不足50%、定位待复核：{localization_review}。这不会触发额外重试。',
      '这是已有蒙版条件下的目标识别，不是原图无标注自动检出率。后两阶段主动改变临时输入，不能与旧28/48自动识别直接比较。',
      '全部阶段从原图制作输入，目标命中后停止重试，固定上下文；源图保持不变，预览alpha保持不变。',
      '8张无目标对照均因没有蒙版被明确拒绝，未人工造码；这不作为无码误报率。仅检测，没有加载SD1.5或评价修复画质。']
    for kind in ('b12','b08','half'):
        rows=[t for t in targets if t['kind']==kind];lines.append(f'{kind}: '+str({s:sum(t["resolvedStage"]==s for t in rows) for s in ("original","remosaic","expanded")})+f'，未命中 {sum(not t["matched"] for t in rows)}。')
    (args.output/'summary.md').write_text('\n'.join(lines)+'\n',encoding='utf-8');print('\n'.join(lines),flush=True)

if __name__=='__main__':main()
