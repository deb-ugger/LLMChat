"""Directed ABI and official-half postprocessing contracts; no GPU/model inference."""
import ctypes as C
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch
import tempfile
import os
import json
from types import SimpleNamespace
import numpy as np
import torch

spec=importlib.util.spec_from_file_location('trt_adapter',Path(__file__).with_name('jasna-trt-parity.py'))
api=importlib.util.module_from_spec(spec);spec.loader.exec_module(api)

class TensorRtContracts(unittest.TestCase):
    def test_fused_argument_order_and_integer_widths(self):
        class Tensor:
            def __init__(self,ptr,shape,strides):self.ptr=ptr;self.shape=shape;self.strides=strides
            def data_ptr(self):return self.ptr
            def stride(self):return self.strides
        source=Tensor(100,(4,3,30,40),(3600,1200,40,1));target=Tensor(200,(4,3,576,576),(995328,331776,576,1))
        vector=Tensor(300,(3,),(1,));values=api.kernel_values(source,target,vector,vector,vector)
        self.assertEqual(len(values),20);self.assertEqual(values[:8],[100,3600,1200,40,200,995328,331776,576])
        self.assertEqual(values[8:17],[4,30,40,576,576,0,0,576,576]);self.assertEqual([C.sizeof(t) for t in api.KERNEL_TYPES],[8]*8+[4]*9+[8]*3)

    def test_half_decoder_retains_class_mask_state_and_rejects_invalid_box(self):
        boxes=torch.tensor([[.5,.5,.2,.4],[.1,.1,0,.3]],dtype=torch.float16)
        logits=torch.tensor([[-9,-9,2],[1,-9,-9]],dtype=torch.float16);masks=torch.zeros((2,4,4),dtype=torch.float16)
        result,audit=api.decode_gpu(torch,boxes,logits,masks,(100,80),lambda *args:[])
        self.assertEqual(len(result),1);self.assertEqual(result[0]['class'],2);self.assertFalse(result[0]['maskNonempty'])
        np.testing.assert_allclose(result[0]['box'],[40,24,60,56],atol=.05)
        self.assertEqual(len(audit),2);self.assertTrue(audit[0]['selectedTop16']);self.assertEqual(audit[0]['maskPixels'],0)
        self.assertEqual(result[0]['maskData']['shape'],[4,4])

    def test_below_threshold_queries_are_saved_but_never_accepted(self):
        boxes=torch.tensor([[.5,.5,.5,.5]],dtype=torch.float16);logits=torch.tensor([[-2,-9,-9]],dtype=torch.float16);masks=torch.ones((1,4,4),dtype=torch.float16)
        result,audit=api.decode_gpu(torch,boxes,logits,masks,(100,100),lambda *args:[])
        self.assertEqual(result,[]);self.assertLess(audit[0]['maxScore'],.25);self.assertEqual(audit[0]['maskPixels'],16)

    def test_relative_resource_path_and_failed_start_are_reported_without_cli_calls(self):
        class Monitor:
            def __init__(self,directory):self.directory=directory
            def start(self):
                if not self.directory.is_absolute():raise AssertionError('relative resource directory')
                self.directory.mkdir(parents=True,exist_ok=True)
                return self
            def set_phase(self,value):pass
            def stop(self,status):return {'status':status,'officialCalls':1}
        def load(name,path):return SimpleNamespace(ResourceMonitor=Monitor) if name=='resources' else SimpleNamespace(mask_components=None)
        with tempfile.TemporaryDirectory() as directory:
            previous=os.getcwd();os.chdir(directory)
            try:
                with patch.object(api.sys,'argv',['probe','--output','relative']),patch.object(api,'load',side_effect=load),patch.object(api,'InstalledTensorRtDetector',side_effect=RuntimeError('intentional startup failure')):
                    with self.assertRaisesRegex(RuntimeError,'intentional startup failure'):api.main()
                record=json.loads(Path('relative/run.json').read_text(encoding='utf-8'))
                self.assertEqual(record['status'],'failed');self.assertEqual(record['resources']['officialCalls'],0)
                self.assertEqual(record['resources']['detectorInitializations'],1)
                self.assertEqual(json.loads(Path('relative/resources/resources.json').read_text(encoding='utf-8')),record['resources'])
            finally:os.chdir(previous)

if __name__=='__main__':unittest.main()
