"""Automatic candidate/coordinate contracts; no model inference or GT-guided cropping."""
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch
import numpy as np
from PIL import Image

spec=importlib.util.spec_from_file_location('auto',Path(__file__).with_name('jasna-auto-detect.py'))
api=importlib.util.module_from_spec(spec);spec.loader.exec_module(api)

class AutomaticContracts(unittest.TestCase):
    def test_uniform_windows_cover_whole_large_input_without_annotations(self):
        image=Image.new('RGB',(864,1152),'white')
        with patch.object(api.worker,'jasna_grid_candidates',return_value=[]):plans=api.automatic_windows(image)
        covered=np.zeros((1152,864),bool)
        for p in plans:
            l,t,r,b=p['rectangle'];self.assertLessEqual(r-l,512);self.assertLessEqual(b-t,512)
            covered[t:b,l:r]=True;self.assertEqual(p['sources'],['tiles512'])
        self.assertTrue(covered.all());self.assertEqual(len(plans),6)

    def test_large_grid_extent_is_bounded_and_windows_deduplicate(self):
        image=Image.new('RGBA',(1100,900),'white')
        with patch.object(api.worker,'jasna_grid_candidates',return_value=[[0,0,1100,900],[0,0,1100,900]]):plans=api.automatic_windows(image)
        self.assertEqual(len({tuple(p['rectangle']) for p in plans}),len(plans))
        for p in plans:
            l,t,r,b=p['rectangle'];self.assertTrue(0<=l<r<=1100 and 0<=t<b<=900);self.assertLessEqual(max(r-l,b-t),512)
            self.assertEqual(p['sources'],['grid','tiles512'])

    def test_small_input_reuses_whole_and_keeps_source_pixels(self):
        image=Image.new('RGBA',(120,90),(7,20,35,100));before=image.tobytes()
        class Fake:
            def detect(self,picture):raise AssertionError('whole already supplied')
        whole=[{'box':[4,6,20,24],'score':.9,'class':0,'maskNonempty':True}]
        with patch.object(api.worker,'jasna_grid_candidates',return_value=[]):result=api.detect_automatic(image,Fake(),whole)
        self.assertEqual(result['predictions'],whole);self.assertEqual(result['inferenceCalls'],0);self.assertEqual(image.tobytes(),before)

    def test_window_predictions_and_components_translate_to_source_coordinates(self):
        image=Image.new('RGB',(700,700),'white');seen=[]
        class Fake:
            def detect(self,picture):
                seen.append(picture.size);return [{'box':[1,2,31,42],'score':.8,'class':0,'maskNonempty':True,'components':[{'box':[3,4,13,14],'maskPixels':10}]}]
        with patch.object(api,'automatic_windows',return_value=[{'rectangle':[188,188,700,700],'sources':['tiles512']}]):
            result=api.detect_automatic(image,Fake(),[])
        self.assertEqual(seen,[(512,512)]);row=result['predictions'][0];self.assertEqual(row['box'],[189,190,219,230])
        self.assertEqual(row['components'][0]['box'],[191,192,201,202]);self.assertEqual(result['inferenceCalls'],1)

    def test_mask_islands_exclude_tiny_noise_and_outside_query(self):
        logits=np.full((100,100),-1,np.float32);logits[10:30,10:30]=1;logits[50:60,50:60]=1
        logits[40,40]=1;logits[80:95,80:95]=1
        parts=api.mask_components(logits,(200,200),[0,0,140,140])
        self.assertEqual([part['box'] for part in parts],[[20.,20.,60.,60.],[100.,100.,120.,120.]])

    def test_component_split_preserves_unrelated_whole_detection(self):
        row={'box':[0,0,100,100],'score':.9,'class':0,'maskNonempty':True,
             'components':[{'box':[0,0,30,40],'maskPixels':1200},{'box':[60,60,90,90],'maskPixels':900}]}
        whole=[{k:v for k,v in row.items() if k!='components'},{'box':[150,150,180,180],'score':.8,'class':0,'maskNonempty':True}]
        split=api.split_predictions([row],whole)
        self.assertEqual({tuple(p['box']) for p in split},{(0,0,30,40),(60,60,90,90),(150,150,180,180)})
        self.assertTrue(all('truth' not in p and 'regionIndex' not in p for p in split))

    def test_crop_edge_duplicates_are_suppressed_but_internal_detail_is_kept(self):
        full={'box':[484,562,544,624],'score':.92,'class':1,'maskNonempty':True}
        part={'box':[483,559,512,627],'score':.52,'class':1,'maskNonempty':True}
        edge=api.mark_window_edges(part,[0,384,512,896],(864,1152));self.assertTrue(edge['clippedAtWindowEdge'])
        kept,removed=api.suppress_clipped_duplicates([full,edge]);self.assertEqual(kept,[full]);self.assertEqual(len(removed),1)
        internal={**part,'clippedAtWindowEdge':False}
        self.assertEqual(api.suppress_clipped_duplicates([full,internal])[0],[full,internal])

    def test_true_image_border_and_high_score_or_other_class_are_not_suppressed(self):
        parent={'box':[0,0,100,100],'score':.9,'class':1,'maskNonempty':True}
        row={'box':[0,0,30,30],'score':.5,'class':1,'maskNonempty':True}
        original_edge=api.mark_window_edges(row,[0,0,512,512],(512,512));self.assertFalse(original_edge['clippedAtWindowEdge'])
        for change in [{'score':.85},{'class':0},{'box':[90,90,120,120]}]:
            candidate={**row,'clippedAtWindowEdge':True,**change}
            self.assertEqual(api.suppress_clipped_duplicates([parent,candidate])[0],[parent,candidate])

if __name__=='__main__':unittest.main()
