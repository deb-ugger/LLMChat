"""Query-only planning and fixed final acceptance contracts; no model or GPU."""
import copy
import importlib.util
from pathlib import Path
import unittest

spec=importlib.util.spec_from_file_location('refine',Path(__file__).with_name('jasna-query-refine.py'))
api=importlib.util.module_from_spec(spec);spec.loader.exec_module(api)
def query(box,score=.195,index=1):return {'box':box,'maxScore':score,'scores':[.001,score,.001],'selectedTop16':True,'maskPixels':100,'query':index}
def prediction(box,score=.9):return {'box':box,'score':score,'class':1,'maskNonempty':True}
def plan(box,window=None):return {'rectangle':window or [0,0,256,256],'queries':[{'box':box,'score':.1,'sourceCall':2,'sourceQuery':7}]}

class QueryContracts(unittest.TestCase):
    def test_model_query_alone_produces_clamped_native256_window(self):
        calls=[{'rectangle':[0,0,346,346],'queries':[query([238.875,106.203125,272.875,149.75])]}]
        result=api.small_query_windows(calls,(346,346),[])
        self.assertEqual(result[0]['rectangle'],[90,0,346,256]);self.assertEqual(result[0]['queries'][0]['sourceQuery'],1)
        poisoned=copy.deepcopy(calls);poisoned[0]['truth']=[[1,2,3,4]];poisoned[0]['queries'][0]['truth']=[4,3,2,1]
        self.assertEqual(api.small_query_windows(poisoned,(346,346),[]),result)

    def test_only_unaccepted_compact_top16_nonempty_queries_can_propose(self):
        valid=query([40,40,70,70]);values=[{**valid,'selectedTop16':False},{**valid,'maskPixels':0},query([0,0,97,10]),query([10,10,20,20],.3),query([10,10,10,20])]
        self.assertEqual(api.small_query_windows([{'rectangle':[0,0,400,400],'queries':values}],(400,400),[]),[])

    def test_covering_baseline_and_already_inferred_window_do_not_run_again(self):
        calls=[{'rectangle':[0,0,346,346],'queries':[query([238,106,272,150])]}]
        self.assertEqual(api.small_query_windows(calls,(346,346),[prediction([234,102,276,154])]),[])
        calls.append({'rectangle':[90,0,346,256],'queries':[]})
        self.assertEqual(api.small_query_windows(calls,(346,346),[]),[])

    def test_duplicate_queries_share_one_window_and_clipped_fragments_are_excluded(self):
        calls=[{'rectangle':[0,0,346,346],'queries':[query([238,106,272,150]),query([239,107,273,151],.1,2)]},
               {'rectangle':[0,100,256,346],'queries':[query([240,40,256,60])]}]
        plans=api.small_query_windows(calls,(346,346),[])
        self.assertEqual(len(plans),1)

    def test_low_query_never_bypasses_final_threshold_or_overwrites_baseline(self):
        baseline=[prediction([20,20,60,60])];snapshot=copy.deepcopy(baseline)
        additions=[prediction([21,21,59,59],.99),prediction([100,100,130,130],.25),prediction([150,150,180,180],.251)]
        additions=[{**row,'window':[0,0,256,256]} for row in additions]
        plans=[plan([20,20,60,60])];plans[0]['queries']+=plan([150,150,180,180])['queries']
        result=api.append_confirmed(baseline,additions,plans)
        self.assertEqual(len(result),2);self.assertEqual(result[0],baseline[0]);self.assertEqual(result[1]['box'],additions[-1]['box']);self.assertEqual(baseline,snapshot)
        self.assertEqual(result[1]['confirmationQueries'][0]['sourceQuery'],7)

    def test_unrelated_context_object_is_rejected_even_when_confident(self):
        row={**prediction([20,20,60,60],.99),'window':[0,0,256,256]};rejected=[]
        self.assertEqual(api.append_confirmed([], [row], [plan([180,180,210,210])],rejected=rejected),[])
        self.assertEqual(rejected[0]['reason'],'unrelated-to-candidate')

    def test_only_queries_from_the_same_window_can_confirm(self):
        row={**prediction([100,100,130,130]),'window':[0,0,256,256]};rejected=[]
        plans=[plan([20,20,50,50]),plan([100,100,130,130],[50,50,306,306])]
        self.assertEqual(api.append_confirmed([], [row], plans,rejected=rejected),[])
        self.assertEqual(rejected[0]['reason'],'unrelated-to-candidate')

    def test_grazing_and_overwide_predictions_are_not_associated(self):
        rows=[{**prediction(box),'window':[0,0,256,256]} for box in [[109,109,120,120],[0,0,250,250]]]
        self.assertEqual(api.append_confirmed([],rows,[plan([100,100,110,110])]),[])

    def test_associated_clipped_duplicate_is_removed_without_changing_baseline(self):
        baseline=[prediction([40,40,120,120],.95)];snapshot=copy.deepcopy(baseline)
        row={**prediction([50,60,80,90],.5),'window':[50,50,306,306],'clippedAtWindowEdge':True};rejected=[]
        result=api.append_confirmed(baseline,[row],[plan([50,60,80,90],row['window'])],rejected=rejected)
        self.assertEqual(result,snapshot);self.assertEqual(baseline,snapshot);self.assertEqual(rejected[0]['reason'],'clipped-duplicate')

    def test_contained_duplicate_is_removed_and_adjacent_new_target_is_kept(self):
        baseline=[prediction([40,40,120,120])];rows=[{**prediction(box),'window':[0,0,256,256]} for box in [[50,60,80,90],[122,60,150,90]]]
        # A single window may have several independently proposed targets.
        plans=[{'rectangle':[0,0,256,256],'queries':plan(rows[0]['box'])['queries']+plan(rows[1]['box'])['queries']}]
        rejected=[];result=api.append_confirmed(baseline,rows,plans,rejected=rejected)
        self.assertEqual(result[0],baseline[0]);self.assertEqual([r['box'] for r in result[1:]],[[122,60,150,90]])
        self.assertEqual(rejected[0]['reason'],'duplicate-baseline')

    def test_missing_window_provenance_is_not_accepted(self):
        rejected=[];self.assertEqual(api.append_confirmed([], [prediction([20,20,40,40])],[plan([20,20,40,40])],rejected=rejected),[])
        self.assertEqual(rejected[0]['reason'],'missing-candidate-context')

if __name__=='__main__':unittest.main()
