import copy
import importlib.util
from pathlib import Path
import unittest


spec = importlib.util.spec_from_file_location("score_game_text_matrix", Path(__file__).with_name("score-game-text-matrix.py"))
quality = importlib.util.module_from_spec(spec)
spec.loader.exec_module(quality)
SOURCE = r"\V[4]ポイントを獲得！次のレベルまであと2ポイント。"
PATTERNS = [r"\\V\[4\]", r"下.{0,3}(级|等级)|升级", r"(还|剩|差).{0,5}[2二两]"]


class DynamicPoints(unittest.TestCase):
    def test_valid_rewordings(self):
        for text in [r"获得\V[4]点！距离下一级还差2点。", r"\V[4]点已获得！升到下个等级还需要两点。",
                     r"已获得\V[4]点，下一个等级剩余二点。", r"获得\V[4]点！距离下1级还差２点。"]:
            with self.subTest(text=text):
                self.assertTrue(quality.dynamic_point_amount(SOURCE, text))

    def test_added_fixed_quantity_is_rejected(self):
        for number in ("1", "2", "一", "二", "两", "１", "２"):
            text = rf"\V[4]获得{number}点！距离下一级还差2点。"
            with self.subTest(text=text):
                score = quality.score_translation(SOURCE, text, PATTERNS)
                self.assertEqual((score["hits"], score["checks"]), (3, 4))
                self.assertFalse(score["dynamicPointAmount"])

    def test_exact_variable_and_remaining_quantity(self):
        for text in [r"获得V[4]点！下一级还差2点。", r"获得\V[3]点！下一级还差2点。",
                     r"获得\V[4]\V[4]点！下一级还差2点。", r"获得\V[4]点！下一级还差3点。",
                     r"获得\V[4]点！下一级还差点数。"]:
            with self.subTest(text=text):
                self.assertFalse(quality.dynamic_point_amount(SOURCE, text))

    def test_other_fixture_retains_original_checks(self):
        self.assertIsNone(quality.dynamic_point_amount("回復薬を2個入手", "获得2个恢复药"))
        score = quality.score_translation("回復薬を2個入手", "获得2个恢复药", ["2", "恢复药"])
        self.assertEqual((score["hits"], score["checks"]), (2, 2))
        self.assertNotIn("dynamicPointAmount", score)

    def test_failed_request_stays_in_denominator_and_old_data_retained(self):
        run = {"hits": 3, "checks": 6, "rows": [
            {"case": 1, "output": r"获得\V[4]点！下一级还差2点。", "hits": 3, "checks": 3},
            {"case": 1, "output": "", "hits": 0, "checks": 3, "error": "TIMEOUT"}]}
        before = copy.deepcopy(run)
        result = quality.rescore_run(run, [(SOURCE, "reference", PATTERNS)])
        self.assertEqual(run, before)
        self.assertEqual((result["hits"], result["checks"]), (4, 8))
        self.assertEqual(result["previousScore"]["checks"], 6)
        self.assertEqual(result["rows"][1]["error"], "TIMEOUT")


if __name__ == "__main__":
    unittest.main()
