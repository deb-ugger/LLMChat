"""Targeted resource-statistics and worker-protocol checks; no models loaded."""
import importlib.util
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
def load(name,path):
    spec=importlib.util.spec_from_file_location(name,path);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module
resources=load('jasna_resources',ROOT/'frontend/src-tauri/src/jasna_resources.py')
worker=load('resource_worker',ROOT/'frontend/src-tauri/src/scheme_test.py')


class ResourceContracts(unittest.TestCase):
    def test_weighted_average_missing_coverage_and_observed_peak(self):
        values=resources.Accumulator()
        for at,value in ((0,10),(1,20),(4,None),(6,5)):values.add(at,{'rss':value})
        result=values.summary()['rss']
        self.assertEqual(result['average'],17.5);self.assertEqual(result['peak'],20);self.assertEqual(result['minimum'],5)
        self.assertEqual(result['samples'],3);self.assertEqual(result['observedMs'],4000)

    def test_zero_is_valid_and_missing_is_never_zero(self):
        values=resources.Accumulator();values.add(0,{'valid':0,'missing':None});values.add(2,{'valid':0,'missing':None})
        self.assertEqual(values.summary()['valid']['average'],0);self.assertEqual(values.summary()['missing']['average'],None)
        self.assertEqual(values.summary()['missing']['samples'],0)

    def test_tree_excludes_other_apps_and_groups_same_physical_engine(self):
        self.assertEqual(resources.descendants(10,{10:1,11:10,12:11,90:1}),{10,11,12})
        rows=[('pid_10_luid_0x1_phys_0_eng_0_engtype_Compute_0',20),('pid_11_luid_0x1_phys_0_eng_0_engtype_Compute_0',15),
              ('pid_12_luid_0x1_phys_0_eng_1_engtype_3D',80),('pid_90_luid_0x1_phys_0_eng_0_engtype_Compute_0',99)]
        self.assertEqual(resources.gpu_process_values(rows,{10,11,12}),(80,35))
        self.assertEqual(resources.gpu_process_values([('pid_10_luid_x_engtype_3D',0)],{10}),(0,None))

    def test_archive_and_repeated_phase_do_not_integrate_inactive_gaps(self):
        class Provider:
            issues={};closed=0
            def sample(self):return {'metrics':{'rss':10},'gpus':[],'processes':[]}
            def close(self):self.closed+=1
        provider=Provider()
        with tempfile.TemporaryDirectory() as directory:
            monitor=resources.ResourceMonitor(directory,provider=provider,interval=100).start()
            monitor.set_phase('initializing');monitor.sample();monitor.set_phase('processing');monitor.sample()
            monitor.set_phase('initializing');monitor.sample()
            result=monitor.stop('cancelled');self.assertIs(monitor.stop(),result)
            self.assertEqual(result['status'],'cancelled');self.assertEqual(provider.closed,1)
            self.assertTrue(Path(result['summaryPath']).is_file());self.assertTrue(Path(result['timelinePath']).is_file())
            self.assertEqual(json.loads(Path(result['summaryPath']).read_text())['metrics']['rss']['peak'],10)
            self.assertLessEqual(result['phases']['initializing']['metrics']['rss']['observedMs'],result['elapsedMs'])

    def test_returning_phase_excludes_time_spent_in_other_phases(self):
        class Provider:
            def sample(self):return {'metrics':{'rss':10},'gpus':[],'processes':[]}
        with tempfile.TemporaryDirectory() as directory:
            monitor=resources.ResourceMonitor(directory,provider=Provider());monitor.started=0
            with patch.object(resources.time,'monotonic',side_effect=[0,1,2,12,13,14]):
                monitor.sample();monitor.set_phase('initializing');monitor.sample()
                monitor.set_phase('processing');monitor.sample();monitor.sample()
                monitor.set_phase('initializing');monitor.sample();monitor.sample()
            self.assertEqual(monitor.phases['initializing'].summary()['rss']['observedMs'],2000)
            self.assertEqual(monitor.overall.summary()['rss']['observedMs'],14000)

    def test_provider_failure_remains_visible(self):
        class Provider:
            issues={}
            def sample(self):raise OSError('counter unavailable')
            def close(self):pass
        with tempfile.TemporaryDirectory() as directory:
            value=resources.ResourceMonitor(directory,provider=Provider(),interval=100).start().stop()
            self.assertEqual(value['metrics'],{});self.assertIn('counter unavailable',value['issues']['sampling'])

    def test_completed_stage_intervals_are_archived_without_sampling(self):
        class Provider:
            def sample(self):return {'metrics':{},'gpus':[],'processes':[]}
            def close(self):pass
        with tempfile.TemporaryDirectory() as directory:
            monitor=resources.ResourceMonitor(directory,provider=Provider(),interval=100).start()
            started=monitor.started
            monitor.record_timing('cropPreparation',started,started+.125)
            monitor.record_timing('cropPreparation',started+.150,started+.375)
            monitor.record_timing('pasteback',started+.300,started+.400)
            result=monitor.stop()
            expected={'cropPreparation':{'count':2,'elapsedMs':350},'pasteback':{'count':1,'elapsedMs':100}}
            self.assertEqual(result['stageTimings'],expected)
            self.assertEqual(json.loads(Path(result['summaryPath']).read_text(encoding='utf-8'))['stageTimings'],expected)
            timeline=[json.loads(row) for row in Path(result['stageTimingsPath']).read_text(encoding='utf-8').splitlines()]
            self.assertEqual(timeline[-1],{'stage':'pasteback','startMs':300,'endMs':400})
            monitor.record_timing('pasteback',started,started+1)
            self.assertEqual(result['stageTimings'],expected)

    def test_official_command_split_requires_an_observed_processing_marker(self):
        with tempfile.TemporaryDirectory() as directory,patch.object(worker,'_RESOURCE_MONITOR') as monitor,patch.object(worker,'emit'):
            worker.run_jasna_command([sys.executable,'-u','-c',"print('Restorer loaded')"],directory)
            records=[call.args for call in monitor.record_timing.call_args_list]
            self.assertEqual([stage for stage,_,_ in records],['officialProcess'])
            monitor.reset_mock()
            script="import time; print('[1/1] Processing fixture.png -> output.png',flush=True); time.sleep(.35)"
            worker.run_jasna_command([sys.executable,'-u','-c',script],directory)
            whole,startup,processing=[call.args for call in monitor.record_timing.call_args_list]
            self.assertEqual([whole[0],startup[0],processing[0]],['officialProcess','officialStartup','officialProcessing'])
            self.assertEqual((startup[1],startup[2],processing[2]),(whole[1],processing[1],whole[2]))
            self.assertGreater(processing[2],processing[1])

    def test_worker_embeds_resources_before_result_and_failure(self):
        source='''class ResourceMonitor:
 def __init__(self,directory):pass
 def start(self):return self
 def set_phase(self,phase):pass
 def stop(self,status='done'):return {'version':1,'status':status,'samples':2,'metrics':{'rss':{'average':10,'peak':20}},'gpus':[]}
'''
        payload={'profile':{'engine':'jasna','operation':'batch','executable':sys.executable,'stateDirectory':str(ROOT/'tmp/resource-fixture')},'resourceMonitorSource':source}
        for failure in (False,True):
            with self.subTest(failure=failure),patch.object(worker,'emit') as emit:
                with patch.object(worker,'process_jasna',side_effect=RuntimeError('original error') if failure else None,return_value={'items':[]}):
                    if failure:
                        with self.assertRaisesRegex(RuntimeError,'original error'):worker.run(payload)
                    else:worker.run(payload)
                messages=[call.args for call in emit.call_args_list]
                resource_events=[(i,args) for i,args in enumerate(messages) if args[0]=='status' and str(args[1]).startswith('JASNA_RESOURCES ')]
                self.assertEqual(len(resource_events),1)
                result=json.loads(resource_events[0][1][1].removeprefix('JASNA_RESOURCES '))
                self.assertEqual(result['status'],'failed' if failure else 'done')
                if not failure:
                    result_index=next(i for i,args in enumerate(messages) if args[0]=='result')
                    self.assertLess(resource_events[0][0],result_index);self.assertIn('resources',messages[result_index][1])

    def test_cancel_finalizes_once_without_overwriting_cancelled_state(self):
        class Monitor:
            count=0
            def stop(self,status):self.count+=1;return {'version':1,'status':status,'metrics':{},'gpus':[],'samples':1}
        monitor=Monitor()
        with patch.object(worker,'_RESOURCE_MONITOR',monitor),patch.object(worker,'_RESOURCE_REPORT',None),patch.object(worker,'_RESOURCE_BATCH',True),patch.object(worker,'emit') as emit:
            first=worker.finish_jasna_resources('cancelled');second=worker.finish_jasna_resources('done')
            self.assertIs(first,second);self.assertEqual(second['status'],'cancelled');self.assertEqual(monitor.count,1);emit.assert_called_once()

    def test_packaged_payload_includes_readable_module(self):
        source=(ROOT/'frontend/src-tauri/src/worker_bundle.rs').read_text(encoding='utf-8')
        self.assertIn('"resourceMonitorSource"',source);self.assertIn('frontend/src-tauri/src/jasna_resources.py',source)
        compile((ROOT/'frontend/src-tauri/src/jasna_resources.py').read_text(encoding='utf-8'),'<resource-module>','exec')


if __name__=='__main__':unittest.main()
