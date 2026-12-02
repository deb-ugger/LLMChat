import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch
import json
from types import SimpleNamespace


spec = importlib.util.spec_from_file_location("compare_text_archives", Path(__file__).with_name("compare-text-archives.py"))
comparison = importlib.util.module_from_spec(spec)
spec.loader.exec_module(comparison)


class ArchiveComparison(unittest.TestCase):
    def test_blind_sheet_separates_identity_and_preserves_context(self):
        row = {"id": "sample", "source": "案内人", "speaker": "宿主", "context": "旅店",
               "baseline": {"status": "failed", "translation": "旧草稿"},
               "candidate": {"status": "completed", "translation": "向导"}}
        sheet, system_a = comparison.blind_review([row], 111)
        self.assertEqual(sheet[0]["context"], row["context"])
        self.assertEqual(sheet[0]["choice"], "")
        self.assertEqual({sheet[0]["A"], sheet[0]["B"]}, {"", "向导"})
        self.assertEqual(sheet[0]["A"] == "向导", system_a["sample"] == "candidate")
        self.assertNotIn("candidate", sheet[0])

    def test_pairs_by_id_with_coverage(self):
        from sacrebleu.metrics import CHRF
        refs = [{"source": "設定", "reference": "设置"}, {"id": "2", "reference": "返回旅店"}]
        base = [{"id": "1", "source": "設定", "status": "completed", "finalTranslation": "设置"},
                {"id": "2", "source": "戻る", "status": "failed", "finalTranslation": "返回旅店"}]
        candidate = [dict(base[1], status="completed"), base[0]]
        result = comparison.compare(refs, base, candidate, CHRF(), 200, 111)
        self.assertEqual(result["systems"]["baseline"]["delivered"], 1)
        self.assertEqual(result["systems"]["candidate"]["delivered"], 2)
        self.assertAlmostEqual(result["systems"]["candidate"]["corpusChrF"], 100)
        self.assertEqual(result["samples"][1]["baseline"]["sentenceChrF"], 0)
        self.assertGreater(result["meanPairedSentenceDelta"], 0)

    def test_scene_identity(self):
        variants = [{"id": "a#1", "status": "completed", "finalTranslation": "保存"},
                    {"id": "a#2", "status": "completed", "finalTranslation": "存档"}]
        rows = [{"id": "a", "source": "セーブ", "variants": variants}]
        with self.assertRaisesRegex(ValueError, "多场景"):
            list(comparison.align([{"id": "a", "reference": "保存"}], rows, rows))
        selected = list(comparison.align([{"id": "a#2", "reference": "存档"}], rows, rows))
        self.assertEqual(selected[0][1][0][3], "存档")
        with self.assertRaisesRegex(ValueError, "缺少"):
            list(comparison.align([{"id": "a#3", "reference": "存档"}], rows, rows))

    def test_reads_bounded_pages(self):
        def page(offset, items, next_offset):
            return SimpleNamespace(stdout=json.dumps({"ok": True, "data": {
                "taskId": "q", "runId": "r", "kind": "text", "total": 2,
                "offset": offset, "items": items, "nextOffset": next_offset}}))
        with patch.object(comparison.subprocess, "run", side_effect=[page(0, [1], 1), page(1, [2], None)]) as invoke:
            self.assertEqual(comparison.read_run("q", "r", Path(".")), [1, 2])
            self.assertEqual(json.loads(invoke.call_args.kwargs["env"]["LLMCHAT_COMPARE_REQUEST"])["offset"], 1)
        with patch.object(comparison.subprocess, "run", return_value=page(0, [1], None)):
            with self.assertRaisesRegex(ValueError, "缺页"):
                comparison.read_run("q", "r", Path("."))


if __name__ == "__main__":
    unittest.main()
