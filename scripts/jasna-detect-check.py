"""Directed contracts for detection-only decoding and scoring; no model inference."""
import importlib.util
from pathlib import Path
import unittest
import numpy as np

spec = importlib.util.spec_from_file_location("detector", Path(__file__).with_name("jasna-detect-eval.py"))
module = importlib.util.module_from_spec(spec);spec.loader.exec_module(module)


class DetectionContracts(unittest.TestCase):
    def test_matching_adjacent_boxes_uses_one_prediction_once(self):
        truth = [[0, 0, 10, 10], [6, 0, 16, 10]]
        predictions = [{"box": [3, 0, 13, 10]}, {"box": [0, 0, 6, 10]}]
        self.assertEqual(module.matched_regions(truth, predictions), [0, 1])
        self.assertEqual(len(module.matched_regions(truth, predictions[:1])), 1)
        self.assertEqual(module.matched_regions(truth, [{"box": [0, 0, 100, 100]}]), [])

    def test_class_aware_nms_and_union_nms(self):
        rows = [{"box": [0, 0, 10, 10], "score": score, "class": label} for score, label in ((.9, 0), (.8, 0), (.7, 1))]
        self.assertEqual(len(module.suppress(rows)), 2)
        self.assertEqual(len(module.suppress(rows, class_aware=False)), 1)

    def test_rfdetr_decodes_sigmoid_normalized_center_boxes(self):
        boxes = np.array([[.5, .5, .2, .4], [.1, .1, 0, .3]])
        logits = np.array([[2, -9, -9], [-9, -9, 1]])
        masks = np.ones((2, 2, 2))
        result = module.decode_rfdetr(boxes, logits, masks, (100, 100), .25)
        self.assertEqual(len(result), 1);np.testing.assert_allclose(result[0]["box"], [40, 30, 60, 70])
        self.assertEqual(result[0]["class"], 0);self.assertTrue(result[0]["maskNonempty"])

    def test_yolo_unpads_boxes_and_keeps_head_class(self):
        prediction = np.zeros((38, 1), np.float32);prediction[:4, 0] = [320, 320, 128, 64]
        prediction[5, 0] = .9;prediction[6, 0] = 1
        proto = np.zeros((32, 160, 160), np.float32);proto[0] = 1
        result = module.decode_yolo(prediction, proto, (320, 160), 2, 0, 160, .25)
        self.assertEqual(len(result), 1);self.assertEqual(result[0]["class"], 1)
        np.testing.assert_allclose(result[0]["box"], [128, 64, 192, 96]);self.assertTrue(result[0]["maskNonempty"])

    def test_optional_component_decoder_does_not_change_official_boxes_or_scores(self):
        boxes=np.array([[.5,.5,.2,.4]]);logits=np.array([[2,-9,-9]]);masks=np.ones((1,4,4));calls=[]
        plain=module.decode_rfdetr(boxes,logits,masks,(100,80),.25)
        def components(mask,size,box):calls.append((mask,size,box));return [{'box':[41,25,59,55]}]
        extra=module.decode_rfdetr(boxes,logits,masks,(100,80),.25,components)
        self.assertEqual({k:v for k,v in extra[0].items() if k!='components'},plain[0])
        self.assertEqual(extra[0]['components'],[{'box':[41,25,59,55]}]);self.assertEqual(len(calls),1)
        np.testing.assert_array_equal(calls[0][0],masks[0]);self.assertEqual(calls[0][1],(100,80))

    def test_effective_masks_and_negative_false_positives_are_separate(self):
        rows = [{"truth": [[0, 0, 10, 10]], "predictions": [{"box": [0, 0, 10, 10], "score": .9, "maskNonempty": True}]},
                {"truth": [], "predictions": [{"box": [0, 0, 10, 10], "score": .9, "maskNonempty": False}]}]
        effective = module.summarize(rows);raw = module.summarize(rows, False)
        self.assertEqual(effective["recall"], 1);self.assertEqual(effective["negativeFalsePositiveImages"], 0)
        self.assertEqual(raw["negativeFalsePositiveImages"], 1);self.assertEqual(raw["falsePositives"], 1)

    def test_empty_mask_cannot_suppress_a_valid_other_model_prediction(self):
        predictions = [{"box": [0, 0, 10, 10], "class": 0, "score": .9, "maskNonempty": False},
                       {"box": [0, 0, 10, 10], "class": 1, "score": .8, "maskNonempty": True}]
        combined = module.combined_predictions(predictions)
        self.assertEqual(len(combined), 1);self.assertEqual(combined[0]["score"], .8)

    def test_merged_neighbor_box_coverage_is_distinct_from_instance_matching(self):
        truth = [[0, 0, 10, 20], [0, 21, 10, 30]]
        predictions = [{"box": [0, 0, 10, 30], "maskNonempty": True}]
        self.assertEqual(len(module.matched_regions(truth, predictions)), 1)
        coverage = module.region_box_coverage([{"name": "adjacent", "truth": truth, "predictions": predictions}])
        self.assertEqual(coverage["coveredRegions"], 2)
        self.assertEqual(coverage["rows"][0]["fractions"], [1., 1.])
        predictions[0]["box"] = [0, 0, 100, 100]
        self.assertEqual(module.region_box_coverage([{"name": "large false box", "truth": truth, "predictions": predictions}])["coveredRegions"], 0)


if __name__ == "__main__":unittest.main()
