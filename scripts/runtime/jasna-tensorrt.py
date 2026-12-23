import base64
import ctypes as C
import importlib
import importlib.util
import os
from pathlib import Path
import sys
import numpy as np

KERNEL_TYPES=([C.c_uint64,C.c_int64,C.c_int64,C.c_int64]*2+[C.c_int]*9+[C.c_uint64]*3)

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
