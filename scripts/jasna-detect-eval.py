"""Detection-only evaluation of installed Jasna v0.12.4 ONNX models on safe fixtures.

No restoration model is loaded. CPU FP32 results are diagnostics, not bitwise
equivalents of the deployed TensorRT FP16 pipeline. See docs/jasna-detection-evaluation.md.
"""
import argparse
import ast
import importlib.util
import json
import time
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw

MODELS = {
    "rfdetr-v6-large": "rfdetr-v6-large.onnx",
    "rfdetr-v6": "rfdetr-v6.onnx",
    "lada-yolo-v4": "lada_mosaic_detection_model_v4_fast.onnx",
}


def overlap(a, b):
    intersection = max(0., min(a[2], b[2]) - max(a[0], b[0])) * max(0., min(a[3], b[3]) - max(a[1], b[1]))
    union = max(0., a[2] - a[0]) * max(0., a[3] - a[1]) + max(0., b[2] - b[0]) * max(0., b[3] - b[1]) - intersection
    return intersection / union if union else 0.


def suppress(rows, threshold=.7, class_aware=True, limit=32):
    selected = []
    for row in sorted(rows, key=lambda row: row["score"], reverse=True):
        if any((not class_aware or row["class"] == old["class"]) and overlap(row["box"], old["box"]) > threshold for old in selected):continue
        selected.append(row)
        if len(selected) == limit:break
    return selected


def combined_predictions(rows):
    return suppress([row for row in rows if row["maskNonempty"]], .5, False, 64)


def matched_regions(boxes, predictions, threshold=.3):
    # Maximum-cardinality one-to-one matching also handles adjacent small regions.
    candidates = [sorted((index for index, row in enumerate(predictions) if overlap(box, row["box"]) >= threshold),
                         key=lambda index: overlap(box, predictions[index]["box"]), reverse=True) for box in boxes]
    owners = {}
    def assign(region, seen):
        for index in candidates[region]:
            if index in seen:continue
            seen.add(index)
            if index not in owners or assign(owners[index], seen):owners[index] = region;return True
        return False
    for region in range(len(boxes)):assign(region, set())
    return sorted(owners.values())


def rectangle_union_area(rectangles):
    if not rectangles:return 0.
    xs = sorted({value for box in rectangles for value in (box[0], box[2])})
    area = 0.
    for left, right in zip(xs, xs[1:]):
        intervals = sorted((box[1], box[3]) for box in rectangles if box[0] < right and box[2] > left)
        height = 0.;end = -float("inf")
        for top, bottom in intervals:
            height += max(0., bottom - max(top, end));end = max(end, bottom)
        area += (right - left) * height
    return area


def intersection_box(a, b):
    box = [max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])]
    return box if box[2] > box[0] and box[3] > box[1] else None


def region_box_coverage(rows):
    """A merged neighboring detection may cover more than one known region.

    This measures boxes, not segmentation pixels; a large unrelated prediction is
    rejected unless at least 30% of its area overlaps the union of true regions.
    """
    hits = total = 0;details = []
    for row in rows:
        eligible = []
        for prediction in row["predictions"]:
            if not prediction["maskNonempty"]:continue
            box = prediction["box"];area = max(0., box[2] - box[0]) * max(0., box[3] - box[1])
            overlap_boxes = [clipped for truth in row["truth"] if (clipped := intersection_box(box, truth))]
            if area and rectangle_union_area(overlap_boxes) / area >= .3:eligible.append(box)
        coverage = []
        for truth in row["truth"]:
            clipped = [part for box in eligible if (part := intersection_box(box, truth))]
            fraction = rectangle_union_area(clipped) / ((truth[2] - truth[0]) * (truth[3] - truth[1]))
            coverage.append(fraction);hits += int(fraction >= .5);total += 1
        details.append({"name": row["name"], "fractions": coverage})
    return {"coveredRegions": hits, "truthRegions": total, "recall": hits / total if total else None,
            "minimumRegionCoverage": .5, "minimumPredictionPurity": .3, "metric": "bounding-box coverage, not segmentation coverage", "rows": details}


def decode_rfdetr(boxes, logits, masks, size, threshold, component_decoder=None):
    width, height = size
    probabilities = 1 / (1 + np.exp(-np.clip(logits, -60, 60)))
    # Jasna v0.12.4 selects the top 16 flattened query/class entries, without a class filter.
    order = np.argsort(probabilities.ravel())[::-1][:min(16, len(boxes))]
    rows = []
    for index in order:
        query, label = divmod(int(index), logits.shape[1]);score = float(probabilities[query, label])
        if score <= threshold:continue
        x, y, w, h = [float(value) for value in boxes[query]]
        box = [(x - w / 2) * width, (y - h / 2) * height, (x + w / 2) * width, (y + h / 2) * height]
        if box[2] <= box[0] or box[3] <= box[1]:continue
        row={"box": box, "score": score, "class": label, "maskNonempty": bool(np.any(masks[query] > 0))}
        if component_decoder is not None:row["components"]=component_decoder(masks[query],size,box)
        rows.append(row)
    return rows


def decode_yolo(prediction, proto, size, gain, left, top, threshold):
    width, height = size
    rows = []
    for row in prediction.T:
        label = int(np.argmax(row[4:6]));score = float(row[4 + label])
        if score <= threshold:continue
        x, y, w, h = [float(value) for value in row[:4]]
        raw = [x - w / 2, y - h / 2, x + w / 2, y + h / 2]
        box = [max(0., (raw[0] - left) / gain), max(0., (raw[1] - top) / gain),
               min(float(width), (raw[2] - left) / gain), min(float(height), (raw[3] - top) / gain)]
        if box[2] <= box[0] or box[3] <= box[1]:continue
        rows.append({"box": box, "score": score, "class": label, "_raw": raw, "_coefficients": row[6:]})
    rows = suppress(rows)
    for row in rows:
        x1, y1, x2, y2 = row.pop("_raw")
        mask = np.tensordot(row.pop("_coefficients"), proto, axes=(0, 0))
        l, r = max(0, int(np.floor(x1 / 640 * mask.shape[1]))), min(mask.shape[1], int(np.ceil(x2 / 640 * mask.shape[1])))
        t, b = max(0, int(np.floor(y1 / 640 * mask.shape[0]))), min(mask.shape[0], int(np.ceil(y2 / 640 * mask.shape[0])))
        row["maskNonempty"] = bool(np.any(mask[t:b, l:r] > 0))
    return rows


class Detector:
    def __init__(self, name, directory, threshold, threads, component_decoder=None):
        import onnxruntime as ort
        self.name, self.threshold = name, threshold
        self.component_decoder=component_decoder
        options = ort.SessionOptions();options.intra_op_num_threads = threads;options.inter_op_num_threads = 1
        options.log_severity_level = 3
        self.path = directory / MODELS[name]
        self.session = ort.InferenceSession(str(self.path), options, providers=["CPUExecutionProvider"])
        self.input = self.session.get_inputs()[0]
        self.shape = self.input.shape
        self.labels = ast.literal_eval(self.session.get_modelmeta().custom_metadata_map.get("names", "{}"))

    def detect(self, image):
        rgb = np.asarray(image.convert("RGB")).astype(np.float32) / 255.
        if self.name.startswith("rfdetr"):
            side = int(self.shape[2]);pixels = cv2.resize(rgb, (side, side), interpolation=cv2.INTER_LINEAR)
            pixels = (pixels - np.array([.485, .456, .406], np.float32)) / np.array([.229, .224, .225], np.float32)
            tensor = np.ascontiguousarray(pixels.transpose(2, 0, 1)[None])
            boxes, logits, masks = self.session.run(["dets", "labels", "masks"], {self.input.name: tensor})
            return decode_rfdetr(boxes[0], logits[0], masks[0], image.size, self.threshold,self.component_decoder)
        width, height = image.size;gain = min(640 / width, 640 / height)
        rw, rh = round(width * gain), round(height * gain);left, top = (640 - rw) // 2, (640 - rh) // 2
        resized = cv2.resize(rgb, (rw, rh), interpolation=cv2.INTER_LINEAR)
        pixels = np.full((640, 640, 3), 114 / 255, np.float32);pixels[top:top + rh, left:left + rw] = resized
        batch = int(self.shape[0]);tensor = np.repeat(np.ascontiguousarray(pixels.transpose(2, 0, 1))[None], batch, axis=0)
        prediction, proto = self.session.run(["output0", "output1"], {self.input.name: tensor})
        return decode_yolo(prediction[0], proto[0], image.size, gain, left, top, self.threshold)


def summarize(rows, effective=True, threshold=.3):
    tp = fp = total = negative = negative_fp = 0
    for row in rows:
        predictions = [item for item in row["predictions"] if not effective or item["maskNonempty"]]
        count = len(matched_regions(row["truth"], predictions, threshold));tp += count;fp += len(predictions) - count;total += len(row["truth"])
        if not row["truth"]:negative += 1;negative_fp += int(bool(predictions))
    return {"truePositives": tp, "falseNegatives": total - tp, "falsePositives": fp, "truthRegions": total,
            "recall": tp / total if total else None, "precision": tp / (tp + fp) if tp + fp else None,
            "negativeImages": negative, "negativeFalsePositiveImages": negative_fp,
            "negativeFalsePositiveRate": negative_fp / negative if negative else None}


def draw_preview(path, rows, dataset):
    sheet = Image.new("RGB", (3 * 360, ((len(rows) + 2) // 3) * 262), "#faf9f4");draw = ImageDraw.Draw(sheet)
    for index, row in enumerate(rows):
        with Image.open(dataset / row["inputPath"]) as image:picture = image.convert("RGB")
        width = picture.width;picture.thumbnail((352, 228));scale = picture.width / width;local = ImageDraw.Draw(picture)
        for box in row["truth"]:local.rectangle(tuple(round(value * scale) for value in box), outline="#db3d30", width=2)
        for detection in row["predictions"]:
            if detection["maskNonempty"]:local.rectangle(tuple(round(value * scale) for value in detection["box"]), outline="#14986b", width=2)
        x, y = index % 3 * 360 + 4, index // 3 * 262 + 4;sheet.paste(picture, (x, y));draw.text((x, y + 233), row["name"][:49], fill="#253748")
    sheet.save(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__);project = Path(__file__).resolve().parents[1]
    parser.add_argument("--dataset", type=Path, default=project / "dist-portable/training-datasets/f19ebaa1-403e-559e-87cc-8483d39cf589")
    parser.add_argument("--models", nargs="+", choices=list(MODELS), default=list(MODELS))
    parser.add_argument("--model-directory", type=Path, default=Path("E:/jasna-windows-nvidia-0.12.4/model_weights"))
    parser.add_argument("--threshold", type=float, default=.25);parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--output", type=Path, default=project / "tmp/codex-jasna-reference-girls-20261130")
    parser.add_argument("--subset", default="detection", help="Named SHA256 list from subsets.json")
    args = parser.parse_args()
    if not 0 <= args.threshold <= 1 or args.threads < 1:parser.error("Invalid threshold or CPU thread count")
    args.output.mkdir(parents=True, exist_ok=True)
    if (args.output / "report.json").exists():parser.error("Report already exists; choose a new output directory")
    truth = json.loads((args.dataset / "truth.json").read_text(encoding="utf-8"))["samples"]
    subsets = json.loads((args.dataset / "subsets.json").read_text(encoding="utf-8"))
    selected = subsets.get(args.subset)
    if not isinstance(selected, list) or not selected or not all(isinstance(key, str) for key in selected):parser.error("Choose an existing named subset from subsets.json")
    selected_hashes = set(selected)
    samples = [sample for sample in truth if sample["sha256"] in selected_hashes]
    if len(samples) != len(selected_hashes):parser.error("Subset contains missing sample hashes")
    if not samples:parser.error("No safe detection fixtures selected")
    probe = {sample["case"]: sample["trueRectangles"] for sample in truth if sample["trueRectangles"]}
    spec = importlib.util.spec_from_file_location("worker", project / "frontend/src-tauri/src/scheme_test.py")
    worker = importlib.util.module_from_spec(spec);spec.loader.exec_module(worker)
    report = {"protocol": {"confidence": args.threshold, "primaryBoxIoU": .3, "secondaryBoxIoU": .5,
              "runtime": "ONNX Runtime CPU FP32", "restorationLoaded": False,
              "whole": "Unassisted full-image detection", "regions512": "Oracle region crops; known truth regions (or their paired clean positions) select the crops. Not end-to-end unknown-image recall."}, "samples": len(samples), "results": {}}
    for model_name in args.models:
        started = time.perf_counter();detector = Detector(model_name, args.model_directory, args.threshold, args.threads)
        model_report = {"modelPath": str(detector.path), "loadSeconds": time.perf_counter() - started, "labels": detector.labels, "modes": {}}
        for mode in ("whole", "regions512"):
            rows = [];mode_started = time.perf_counter()
            for index, sample in enumerate(samples):
                with Image.open(args.dataset / sample["inputPath"]) as image:original = image.convert("RGB")
                started = time.perf_counter()
                if mode == "whole":predictions = detector.detect(original)
                else:
                    rectangles = worker.jasna_preprocess_rectangles(original.size,
                        {"mode": "regions", "padding": 96, "minimumSize": 512}, sample.get("controlProbeBoxes") or probe[sample["case"]])
                    predictions = []
                    for l, t, r, b in rectangles:
                        for detection in detector.detect(original.crop((l, t, r, b))):
                            box = detection["box"];predictions.append({**detection, "box": [box[0] + l, box[1] + t, box[2] + l, box[3] + t]})
                    predictions = suppress(predictions, .5, False, 64)
                rows.append({"name": sample["name"], "case": sample["case"], "inputPath": sample["inputPath"], "sha256": sample["sha256"],
                             "truth": sample["trueRectangles"], "predictions": predictions, "seconds": time.perf_counter() - started})
                if index % 5 == 0:print(json.dumps({"model": model_name, "mode": mode, "current": index + 1, "total": len(samples)}), flush=True)
                (args.output / "state.json").write_text(json.dumps({"model": model_name, "mode": mode, "current": index + 1, "total": len(samples), "state": "running"}), encoding="utf-8")
            model_report["modes"][mode] = {"seconds": time.perf_counter() - mode_started, "effectiveMasksIoU03": summarize(rows),
                "effectiveMasksIoU05": summarize(rows, True, .5), "boxesIoU03": summarize(rows, False), "regionBoxCoverage": region_box_coverage(rows), "rows": rows}
            draw_preview(args.output / f"{model_name}-{mode}.png", rows, args.dataset)
        report["results"][model_name] = model_report;del detector
        (args.output / "partial.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        print(json.dumps({"model": model_name, "summary": {mode: row["effectiveMasksIoU03"] for mode, row in model_report["modes"].items()}}), flush=True)
    # An ensemble is evaluated from the same recorded predictions, without another inference.
    if len(report["results"]) > 1:
        report["ensemble"] = {}
        for mode in ("whole", "regions512"):
            all_rows = [model["modes"][mode]["rows"] for model in report["results"].values()]
            merged = [{**all_rows[0][index], "predictions": combined_predictions([prediction for rows in all_rows for prediction in rows[index]["predictions"]])} for index in range(len(samples))]
            report["ensemble"][mode] = {"effectiveMasksIoU03": summarize(merged), "rows": merged}
        left = report["results"].get("lada-yolo-v4", {}).get("modes", {}).get("whole")
        right = report["results"].get("rfdetr-v6", {}).get("modes", {}).get("regions512")
        if left and right:
            merged = [{**row, "predictions": combined_predictions(row["predictions"] + right["rows"][index]["predictions"])} for index, row in enumerate(left["rows"])]
            report["strategies"] = {"ladaWholePlusV6KnownRegion512": {"effectiveMasksIoU03": summarize(merged),
                "effectiveMasksIoU05": summarize(merged, True, .5), "regionBoxCoverage": region_box_coverage(merged), "rows": merged}}
    (args.output / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    (args.output / "state.json").write_text(json.dumps({"state": "done", "samples": len(samples)}), encoding="utf-8")
    print(str(args.output / "report.json"), flush=True)


if __name__ == "__main__":main()
