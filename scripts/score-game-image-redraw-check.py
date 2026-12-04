import importlib.util
from pathlib import Path
import tempfile
import unittest

from PIL import Image


spec = importlib.util.spec_from_file_location("score_game_image_redraw", Path(__file__).with_name("score-game-image-redraw.py"))
scoring = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scoring)


class ImageRedrawScoring(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.original = Image.new("RGBA", (8, 8), (0, 0, 0, 255))
        self.original.putpixel((7, 7), (0, 0, 0, 0))
        self.original.save(self.directory / "original.png")
        self.case = {"id": "menu", "source": "original.png", "regions": [
            {"id": "start", "box": [1, 1, 5, 4], "expected": "开始！"},
            {"id": "back", "box": [4, 1, 7, 4], "expected": "返回", "changeRequired": False},
        ], "controls": [{"id": "gem", "box": [1, 1, 2, 2]}]}
        self.candidate = self.original.copy()
        self.candidate.putpixel((2, 2), (255, 255, 255, 255))
        self.candidate.putpixel((4, 2), (255, 255, 255, 255))

    def run_with(self, **result):
        self.candidate.save(self.directory / "candidate.png")
        row = {"caseId": "menu", "output": "candidate.png", "elapsedMs": 2500, "samplingCalls": 2}
        return scoring.score_manifest({"cases": [self.case], "runs": [
            {"id": "candidate", "results": [{**row, **result}]},
        ]}, self.directory)["runs"][0]

    def test_exact_scope_including_overlap_and_text(self):
        run = self.run_with(observed={"start": "开\n始！", "back": "返回"})
        row = run["results"][0]
        self.assertEqual((row["status"], row["changedPixels"], row["outsideChangedPixels"]), ("passed", 2, 0))
        self.assertEqual([region["changedPixels"] for region in row["regions"]], [2, 1])
        self.assertEqual(run["summary"]["characterErrorRate"], 0)
        self.assertEqual(len(row["selectionSha256"]), 64)

    def test_alpha_and_hidden_color_change_outside_are_reported(self):
        self.candidate.putpixel((0, 0), (0, 0, 0, 127))
        self.candidate.putpixel((7, 7), (1, 0, 0, 0))
        row = self.run_with(observed={"start": "开始！", "back": "返回"})["results"][0]
        self.assertEqual((row["status"], row["outsideChangedPixels"], row["protectedChangedPixels"]), ("failed", 2, 0))

    def test_controls_are_protected_inside_allowed_boxes(self):
        self.candidate.putpixel((1, 1), (200, 200, 200, 255))
        row = self.run_with(observed={"start": "开始！", "back": "返回"})["results"][0]
        self.assertEqual((row["outsideChangedPixels"], row["protectedChangedPixels"]), (0, 1))
        self.assertEqual(row["status"], "failed")

    def test_untested_text_is_separate_from_empty_or_incorrect_transcription(self):
        self.assertEqual(self.run_with(observed={"back": "返回"})["results"][0]["status"], "unverified")
        run = self.run_with(observed={"start": "开始?", "back": ""})
        self.assertEqual(run["results"][0]["status"], "failed")
        self.assertEqual(run["summary"]["characterErrorRate"], 3 / 5)
        self.assertEqual(run["summary"]["textRegionsChecked"], 2)

    def test_missing_edits_and_wrong_dimensions_fail(self):
        self.candidate = self.original.copy()
        self.assertEqual(self.run_with(observed={"start": "开始！", "back": "返回"})["results"][0]["status"], "failed")
        self.candidate = Image.new("RGBA", (4, 4), "#000000")
        self.assertIn("Expected dimensions", self.run_with()["results"][0]["failure"])

    def test_baseline_comparison_and_missing_cases(self):
        self.candidate.save(self.directory / "candidate.png")
        result = {"caseId": "menu", "output": "candidate.png", "observed": {"start": "开始！", "back": "返回"}}
        runs = scoring.score_manifest({"cases": [self.case], "runs": [
            {"id": "original", "results": [{**result, "elapsedMs": 5400000, "samplingCalls": 20}]},
            {"id": "hybrid", "results": [{**result, "elapsedMs": 2500, "samplingCalls": 2}]},
            {"id": "missed", "results": []},
        ]}, self.directory)["runs"]
        self.assertEqual(runs[1]["results"][0]["comparisonToBaseline"],
                         {"elapsedDeltaMs": -5397500, "speedup": 2160, "samplingCallsDelta": -18})
        self.assertEqual(runs[2]["results"][0]["status"], "missing")
        self.assertIsNone(runs[2]["summary"]["totalElapsedMs"])
        self.assertEqual(runs[2]["summary"]["textRegions"], 2)

    def test_source_hash_and_box_must_match_frozen_fixture(self):
        self.case["sourceSha256"] = "changed"
        with self.assertRaisesRegex(ValueError, "Source PNG hash changed"):
            self.run_with()
        del self.case["sourceSha256"]
        self.case["regions"][0]["box"] = [1, 1, 10, 4]
        with self.assertRaisesRegex(ValueError, "Box outside image"):
            self.run_with()


if __name__ == "__main__":
    unittest.main(verbosity=2)
