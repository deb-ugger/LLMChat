"""Detection-only parity using installed Jasna FP16 engine and fused CUDA preprocess."""
import argparse
import base64
import ctypes as C
from datetime import datetime,timezone,timedelta
import hashlib
import importlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import uuid
import numpy as np
from PIL import Image,ImageOps

ROOT=Path(__file__).resolve().parents[1]
KERNEL_TYPES=([C.c_uint64,C.c_int64,C.c_int64,C.c_int64]*2+[C.c_int]*9+[C.c_uint64]*3)
SELECTED=['ref-deepseek-full-b08.png','ref-deepseek-portrait-b08.png','ref-deepseek-portrait-b12-s050.png',
          'ref-deepseek-full-b12-s050.png','ref-grok-full-b12-s050.png',
          'ref-detect-grok-full-clean-control.png','ref-detect-deepseek-full-clean-control.png']
def now():return datetime.now(timezone(timedelta(hours=8))).isoformat()
def load(name,path):
    spec=importlib.util.spec_from_file_location(name,path);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module
def save(path,value):
    temporary=path.with_suffix('.tmp');temporary.write_text(json.dumps(value,ensure_ascii=False,indent=2),encoding='utf-8');temporary.replace(path)
def kernel_values(frames,out,mean,std,fill):
    batch,_,h,w=frames.shape;oh,ow=out.shape[2:]
    return [frames.data_ptr(),*frames.stride()[:3],out.data_ptr(),*out.stride()[:3],batch,h,w,oh,ow,0,0,ow,oh,mean.data_ptr(),std.data_ptr(),fill.data_ptr()]

class InstalledFusedResize:
    def __init__(self,installation,torch):
        self.torch=torch;self.driver=C.WinDLL('nvcuda.dll');d=self.driver
        declarations={'cuInit':([C.c_uint],C.c_int),'cuModuleLoadData':([C.POINTER(C.c_void_p),C.c_void_p],C.c_int),
          'cuModuleGetFunction':([C.POINTER(C.c_void_p),C.c_void_p,C.c_char_p],C.c_int),
          'cuFuncGetParamInfo':([C.c_void_p,C.c_size_t,C.POINTER(C.c_size_t),C.POINTER(C.c_size_t)],C.c_int),
          'cuLaunchKernel':([C.c_void_p]+[C.c_uint]*7+[C.c_void_p,C.POINTER(C.c_void_p),C.POINTER(C.c_void_p)],C.c_int),
          'cuGetErrorString':([C.c_int,C.POINTER(C.c_char_p)],C.c_int),'cuModuleUnload':([C.c_void_p],C.c_int)}
        for name,(args,result) in declarations.items():getattr(d,name).argtypes=args;getattr(d,name).restype=result
        torch.cuda.init();torch.cuda.set_device(0);self.check(d.cuInit(0),'cuInit')
        self.path=installation/'resize_normalize.fatbin';self.image=C.create_string_buffer(self.path.read_bytes());self.module=C.c_void_p();self.function=C.c_void_p()
        self.check(d.cuModuleLoadData(C.byref(self.module),self.image),'cuModuleLoadData')
        self.check(d.cuModuleGetFunction(C.byref(self.function),self.module,b'resize_normalize_fp16'),'cuModuleGetFunction')
        self.parameters=[]
        for index,kind in enumerate(KERNEL_TYPES):
            offset=C.c_size_t();size=C.c_size_t();self.check(d.cuFuncGetParamInfo(self.function,index,C.byref(offset),C.byref(size)),'cuFuncGetParamInfo')
            if size.value!=C.sizeof(kind):raise RuntimeError('Installed fused preprocess ABI differs at parameter '+str(index))
            self.parameters.append({'index':index,'offset':offset.value,'size':size.value})
        if d.cuFuncGetParamInfo(self.function,len(KERNEL_TYPES),C.byref(offset),C.byref(size))==0:raise RuntimeError('Installed fused preprocess has additional parameters')
        self.mean=torch.tensor([.485,.456,.406],dtype=torch.float32,device='cuda')
        self.std=torch.tensor([.229,.224,.225],dtype=torch.float32,device='cuda');self.fill=torch.zeros(3,dtype=torch.float32,device='cuda')
    def check(self,code,operation):
        if code:
            message=C.c_char_p();self.driver.cuGetErrorString(code,C.byref(message))
            raise RuntimeError(f'{operation}: CUDA {code}: {message.value}')
    def run(self,frames,side):
        torch=self.torch;out=torch.empty((frames.shape[0],3,side,side),dtype=torch.float16,device='cuda')
        values=kernel_values(frames,out,self.mean,self.std,self.fill)
        typed=[kind(value) for kind,value in zip(KERNEL_TYPES,values)];pointers=(C.c_void_p*len(typed))(*[C.cast(C.pointer(value),C.c_void_p) for value in typed])
        self.check(self.driver.cuLaunchKernel(self.function,(side+15)//16,(side+15)//16,frames.shape[0],16,16,1,0,
                 C.c_void_p(torch.cuda.current_stream().cuda_stream),pointers,None),'cuLaunchKernel')
        self.frames=frames
        return out
    def close(self):
        if self.module:self.check(self.driver.cuModuleUnload(self.module),'cuModuleUnload');self.module=None

def decode_gpu(torch,boxes,logits,masks,size,component_decoder):
    width,height=size;prob=logits.sigmoid();classes=logits.shape[1]
    scores,selected=prob.flatten().topk(min(16,boxes.shape[0]));queries=selected//classes
    x,y,w,h=boxes.unbind(-1)
    scaled=torch.stack(((x-.5*w)*width,(y-.5*h)*height,(x+.5*w)*width,(y+.5*h)*height),dim=-1)
    raw_boxes=scaled.float().cpu().numpy();raw_scores=prob.float().cpu().numpy()
    mask_pixels=(masks>0).flatten(1).sum(1).cpu().numpy()
    selected_queries=queries.cpu().tolist();selected_labels=(selected%classes).cpu().tolist();selected_scores=scores.float().cpu().tolist()
    selected_masks=masks[queries].cpu().numpy();predictions=[]
    for slot,(query,label,score) in enumerate(zip(selected_queries,selected_labels,selected_scores)):
        box=raw_boxes[query].tolist()
        if score<=.25 or box[2]<=box[0] or box[3]<=box[1]:continue
        predictions.append({'box':box,'score':score,'class':label,'maskNonempty':bool(mask_pixels[query]),
                            'maskData':{'shape':list(selected_masks[slot].shape),'bits':base64.b64encode(np.packbits(selected_masks[slot]>0,bitorder='little').tobytes()).decode('ascii')},
                            'components':component_decoder(selected_masks[slot],size,box)})
    audit=[{'query':query,'box':box.tolist(),'scores':raw_scores[query].tolist(),'maxScore':float(raw_scores[query].max()),
            'maskPixels':int(mask_pixels[query]),'selectedTop16':query in selected_queries} for query,box in enumerate(raw_boxes)]
    return predictions,audit

class InstalledTensorRtDetector:
    def __init__(self,installation,component_decoder):
        import torch
        self.torch=torch;self.component_decoder=component_decoder
        self.dll_handles=[os.add_dll_directory(str(p)) for p in [installation,installation/'tensorrt_libs',Path(torch.__file__).parent/'lib']]
        sys.path.insert(0,str(installation));self.trt=importlib.import_module('tensorrt_bindings.tensorrt')
        self.logger=self.trt.Logger(self.trt.Logger.ERROR);self.runtime=self.trt.Runtime(self.logger)
        major,minor=torch.cuda.get_device_capability(0)
        self.path=installation/f'model_weights/rfdetr-v6.bs1-4.fp16.sm{major}{minor}.win.engine'
        if not self.path.is_file():raise ValueError('缺少官方v6 FP16检测缓存，请先在Jasna运行一次v6检测：'+str(self.path))
        self.engine=self.runtime.deserialize_cuda_engine(self.path.read_bytes())
        if self.engine is None:raise RuntimeError('Official cached FP16 engine could not be deserialized')
        names={self.engine.get_tensor_name(i) for i in range(self.engine.num_io_tensors)}
        if names!={'input','dets','labels','masks'} or any(self.engine.get_tensor_dtype(name)!=self.trt.DataType.HALF for name in names):raise RuntimeError('Unsupported cached detector IO')
        self.side=int(self.engine.get_tensor_shape('input')[2]);self.context=self.engine.create_execution_context()
        if self.context is None or not self.context.set_input_shape('input',(4,3,self.side,self.side)):raise RuntimeError('Cached engine rejected official image batch size4')
        self.outputs={name:torch.empty(tuple(self.context.get_tensor_shape(name)),dtype=torch.float16,device='cuda') for name in ['dets','labels','masks']}
        for name,tensor in self.outputs.items():self.context.set_tensor_address(name,tensor.data_ptr())
        self.fused=InstalledFusedResize(installation,torch)
    def smoke(self):
        torch=self.torch;frames=torch.zeros((4,3,17,23),dtype=torch.uint8,device='cuda')
        out=self.fused.run(frames,self.side);torch.cuda.synchronize()
        expected=(-self.fused.mean/self.fused.std).half()[None,:,None,None]
        error=float((out-expected).abs().max().item())
        if not torch.isfinite(out).all() or error>.02:raise RuntimeError('Installed fused preprocess failed constant-color normalization check')
        return {'maximumNormalizedError':error,'kernelParameters':self.fused.parameters,'inputShape':[4,3,self.side,self.side],
                'torch':str(torch.__version__),'cuda':torch.version.cuda,'gpu':torch.cuda.get_device_name(0)}
    def detect(self,image):
        torch=self.torch;array=np.ascontiguousarray(np.asarray(image.convert('RGB')).transpose(2,0,1))
        frames=torch.from_numpy(array).unsqueeze(0).expand(4,-1,-1,-1).contiguous().to('cuda')
        tensor=self.fused.run(frames,self.side);self.context.set_tensor_address('input',tensor.data_ptr())
        if not self.context.execute_async_v3(torch.cuda.current_stream().cuda_stream):raise RuntimeError('TensorRT detection execution failed')
        torch.cuda.synchronize()
        return decode_gpu(torch,self.outputs['dets'][0],self.outputs['labels'][0],self.outputs['masks'][0],image.size,self.component_decoder)
    def close(self):
        self.torch.cuda.synchronize();self.fused.close();self.outputs.clear();self.context=None;self.engine=None;self.runtime=None

def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--output',type=Path,required=True);parser.add_argument('--smoke-only',action='store_true')
    parser.add_argument('--installation',type=Path,default=Path('E:/jasna-windows-nvidia-0.12.4'))
    parser.add_argument('--cached',type=Path,default=ROOT/'tmp/codex-jasna-auto-detect-20261201')
    parser.add_argument('--dataset',type=Path,default=ROOT/'dist-portable/training-datasets/f19ebaa1-403e-559e-87cc-8483d39cf589')
    args=parser.parse_args();args.output=args.output.resolve();args.output.mkdir(parents=True,exist_ok=True)
    marker=args.output/('smoke.json' if args.smoke_only else 'run.json')
    if marker.exists():parser.error('Choose a fresh run directory')
    api=load('auto',ROOT/'scripts/jasna-auto-detect.py');evaluation=load('eval',ROOT/'scripts/jasna-auto-detect-eval.py')
    monitor=None;detector=None;record=None;report=None;started_at=now();started=time.perf_counter()
    if not args.smoke_only:
        resource=load('resources',ROOT/'frontend/src-tauri/src/jasna_resources.py')
        monitor=resource.ResourceMonitor(args.output/'resources').start();monitor.set_phase('initializing')
    try:
        detector=InstalledTensorRtDetector(args.installation,api.mask_components)
        smoke=detector.smoke()
        if args.smoke_only:save(marker,smoke);print(json.dumps(smoke),flush=True);return
        cached=json.loads((args.cached/'predictions.json').read_text(encoding='utf-8'))['rows'];cached_by_name={r['name']:r for r in cached}
        labels=json.loads((args.dataset/'truth.json').read_text(encoding='utf-8'))['samples'];by_name={r['name']:r for r in labels}
        record={'queueId':str(uuid.uuid4()),'runId':str(uuid.uuid4()),'startedAt':started_at,'status':'running','oracle':False,'restorationLoaded':False,
           'commit':subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip(),'threshold':.25,'samples':SELECTED,'completed':0,'inferenceCalls':0,
           'engine':str(detector.path),'engineSha256':hashlib.sha256(detector.path.read_bytes()).hexdigest(),
           'kernel':str(detector.fused.path),'kernelSha256':hashlib.sha256(detector.fused.path.read_bytes()).hexdigest(),'preprocess':smoke,'tenMinuteReviewAt':None}
        save(marker,record);predicted=[]
        if monitor:monitor.set_phase('processing')
        for name in SELECTED:
            item=cached_by_name[name];sample=by_name[name];path=args.dataset/item['inputPath']
            assert hashlib.sha256(path.read_bytes()).hexdigest()==item['sha256']
            with Image.open(path) as source:image=ImageOps.exif_transpose(source).convert('RGBA')
            whole,queries=detector.detect(image);calls=[{'rectangle':[0,0,*image.size],'sources':['whole'],'predictions':whole,'queries':queries}];record['inferenceCalls']+=1
            crops=[]
            for plan in item['windows']:
                if plan.get('reusedWhole'):continue
                rectangle=plan['rectangle']
                with image.crop(tuple(rectangle)) as crop:local,queries=detector.detect(crop)
                rows=[api.mark_window_edges(api.translate(row,rectangle),rectangle,image.size) for row in local]
                calls.append({'rectangle':rectangle,'sources':plan['sources'],'predictions':rows,'queries':queries});crops.extend(rows);record['inferenceCalls']+=1
            raw=api.metrics.combined_predictions(whole+crops);filtered,removed=api.suppress_clipped_duplicates(raw)
            predicted.append({'name':name,'sha256':item['sha256'],'whole':whole,'predictions':filtered,'rawPredictions':raw,'suppressed':removed,'calls':calls})
            record['completed']+=1;save(args.output/'predictions.json',{'oracle':False,'rows':predicted});save(marker,record)
            print(json.dumps({'completed':record['completed'],'name':name,'inferenceCalls':record['inferenceCalls']}),flush=True)
        # Ground truth is only attached after the seven images have been fully inferred and persisted.
        scored=[{'name':r['name'],'sha256':r['sha256'],'truth':by_name[r['name']]['trueRectangles'],'predictions':r['predictions']} for r in predicted]
        cpu_raw=json.loads((args.cached/'clipped-replay.json').read_text(encoding='utf-8'))['result']['rows'];cpu_rows=[r for r in cpu_raw if r['name'] in SELECTED]
        whole_rows=[{**r,'predictions':p['whole']} for r,p in zip(scored,predicted)]
        record.update(status='done',endedAt=now(),seconds=time.perf_counter()-started,sourceHashesUnchanged=all(hashlib.sha256((args.dataset/cached_by_name[n]['inputPath']).read_bytes()).hexdigest()==cached_by_name[n]['sha256'] for n in SELECTED))
        report={'run':record,'cpu':evaluation.details(api,cpu_rows),'trt':evaluation.details(api,scored),'trtWhole':evaluation.details(api,whole_rows),
                'limits':'Actual installed FP16 engine/fused preprocessing, not the official GUI end-to-end. Seven representative safe images only; CPU whole baseline and geometry come from the prior automatic run.'}
        save(args.output/'report.json',report);save(marker,record)
        print(json.dumps({name:report[name]['strictIoU03'] for name in ['cpu','trt','trtWhole']}),flush=True)
    finally:
        failure=sys.exc_info()[1]
        if detector:detector.close()
        if monitor:
            summary=monitor.stop('failed' if failure else 'done')
            summary['detectorInitializations']=summary.get('officialCalls',0);summary['officialCalls']=0
            save(args.output/'resources/resources.json',summary)
            if record is None:record={'startedAt':started_at,'status':'failed','error':str(failure)}
            elif failure:record.update(status='failed',error=str(failure),endedAt=now())
            record['resources']=summary;save(marker,record)
            if report:save(args.output/'report.json',report)

if __name__=='__main__':main()
