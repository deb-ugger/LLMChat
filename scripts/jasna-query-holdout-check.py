"""Source grouping, complete-cache reuse and frozen-rule contracts; no GPU/model."""
import importlib.util
from pathlib import Path
import unittest

spec=importlib.util.spec_from_file_location('holdout',Path(__file__).with_name('jasna-query-holdout.py'))
api=importlib.util.module_from_spec(spec);spec.loader.exec_module(api)

class ReplayContracts(unittest.TestCase):
    def test_variants_stay_in_original_source_group_and_all_controls_are_selected(self):
        names=['ref-gpt-full-b08.png','ref-gpt-portrait-b12-s050.png','ref-claude-full-b12.png',
               'ref-deepseek-portrait-b08.png','ref-grok-full-b12-s050.png',
               'ref-detect-deepseek-full-clean-control.png','ref-detect-grok-portrait-clean-control.png']
        selected=api.select_cohort([{'name':name} for name in names])
        self.assertEqual(len(selected),5);self.assertNotIn(names[3],[r['name'] for r in selected])
        self.assertEqual(api.source_role(names[0]),api.source_role(names[1]))

    def test_geometry_reuses_whole_and_duplicate_windows_only_once(self):
        row={'windows':[{'rectangle':[0,0,346,346]},{'rectangle':[0,8,346,328]},{'rectangle':[0,8,346,328]}]}
        self.assertEqual(api.stage_rectangles(row),[(0,0,346,346),(0,8,346,328)])

    def test_complete_cache_returns_without_inference_and_partial_cache_is_visible(self):
        row={'name':'ref-gpt-full-b08.png','sha256':'same','windows':[{'rectangle':[0,0,346,346]}]}
        cached={'sha256':'same','calls':[{'rectangle':[0,0,346,346],'queries':[{}]*200}],'predictions':[]}
        self.assertIs(api.complete_stage_cache(row,cached),cached)
        self.assertIsNone(api.complete_stage_cache(row,None))
        with self.assertRaisesRegex(ValueError,'Incomplete'):api.complete_stage_cache(row,{**cached,'calls':[]})
        with self.assertRaisesRegex(ValueError,'changed'):api.complete_stage_cache(row,{**cached,'sha256':'other'})

    def test_confirmation_reuse_requires_same_source_and_deduplicates_nothing_silently(self):
        call={'rectangle':[10,20,266,276],'predictions':[],'queries':[{}]*200};cached={'sha256':'same','calls':[call]}
        self.assertIs(api.confirmation_lookup(cached,'same')[(10,20,266,276)],call)
        with self.assertRaises(ValueError):api.confirmation_lookup(cached,'other')
        with self.assertRaises(ValueError):api.confirmation_lookup({**cached,'calls':[call,call]},'same')

    def test_frozen_hash_ignores_only_line_endings(self):
        self.assertEqual(api.canonical_hash(b'a\r\nb\r\n'),api.canonical_hash(b'a\nb\n'))
        self.assertNotEqual(api.canonical_hash(b'a\nb\n'),api.canonical_hash(b'a\nc\n'))

if __name__=='__main__':unittest.main()
