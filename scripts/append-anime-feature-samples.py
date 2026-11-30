"""Transfer scalar mosaic characteristics to newly generated non-explicit anime references."""
import argparse
import csv
import importlib.util
import io
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageOps

spec = importlib.util.spec_from_file_location("fixtures", Path(__file__).with_name("generate-safe-mosaic-samples.py"))
fixtures = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixtures)


def features(rgb):
    rgb = rgb.astype(np.float64)
    gray = rgb @ np.array([.2126, .7152, .0722])
    dx, dy = np.abs(np.diff(gray, axis=1)).mean(axis=0), np.abs(np.diff(gray, axis=0)).mean(axis=1)
    periods = []
    for step in range(3, 25):
        scores = []
        for edge in (dx, dy):
            scores.append(max((float(edge[phase::step].mean()) / (float(edge.mean()) + 1e-6)
                               for phase in range(step) if len(edge[phase::step]) >= 3), default=0))
        periods.append((sum(scores) / 2, step))
    return {"rgbMean": np.round(rgb.mean(axis=(0, 1)), 3).tolist(), "rgbStd": np.round(rgb.std(axis=(0, 1)), 3).tolist(),
            "lumaP10P90": np.round(np.percentile(gray, [10, 90]), 3).tolist(),
            "edgeMean": round(float((dx.mean() + dy.mean()) / 2), 4),
            "neighborFlatFraction": round(float((np.max(np.abs(np.diff(rgb, axis=1)), axis=2) <= 2).mean()), 4),
            "periodCandidates": [{"period": step, "score": round(score, 4)} for score, step in sorted(periods, reverse=True)[:4]]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    project = Path(__file__).resolve().parents[1]
    parser.add_argument("--dataset", type=Path, default=project / "dist-portable/training-datasets/f19ebaa1-403e-559e-87cc-8483d39cf589")
    parser.add_argument("--feature-run", type=Path, default=project / "dist-portable/jasna-state/test-tasks/a73aa886-6f97-44bf-8efa-7b4d04238402/c41a648e-8fcf-4bdf-8b7c-e6962b44cbfa/run.json")
    parser.add_argument("--source", action="append", required=True, help="case number=generated clean image")
    args = parser.parse_args();root = args.dataset.resolve()
    sources = {int(key): Path(value) for key, value in (entry.split("=", 1) for entry in args.source)}
    if set(sources) != set(range(1, 7)):parser.error("Provide six newly generated references")
    manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
    annotations = json.loads((root / manifest["annotationsFile"]).read_text(encoding="utf-8"))
    truth = json.loads((root / "truth.json").read_text(encoding="utf-8"))
    if any("matched-" in image["path"] for image in manifest["images"]):parser.error("Matched samples already exist")
    source_run = json.loads(args.feature_run.read_text(encoding="utf-8"))
    if len(source_run["images"]) != 6:raise ValueError("Expected the original six-image feature source")
    targets = []
    # Only numbers leave this loop. No source crops, masks or silhouettes are copied.
    for case, entry in enumerate(source_run["images"], 1):
        with Image.open(entry["path"]) as image:pixels = np.asarray(image.convert("RGB"))
        width, height, boxes = fixtures.CASES[case - 1]
        if pixels.shape[:2] != (height, width) or entry["regions"] != boxes:raise ValueError("Feature source geometry differs")
        targets.append([{"case": case, "region": index + 1, "imageSize": [width, height], "box": box,
                         **features(pixels[box[1]:box[3], box[0]:box[2]])} for index, box in enumerate(boxes)])
    additions = []
    for case, (width, height, boxes) in enumerate(fixtures.CASES, 1):
        with Image.open(sources[case]) as image:clean = ImageOps.fit(image.convert("RGBA"), (width, height), method=Image.Resampling.LANCZOS)
        reference = fixtures.png(clean);ref_hash = fixtures.digest(reference)
        for block in (12, 15, 0):
            negative = not block;regions = [] if negative else boxes
            result = clean.copy() if negative else fixtures.corrupt(clean, boxes, block, 1)
            sigmas = []
            if not negative:
                after = np.array(result)
                for index, (l, t, r, b) in enumerate(boxes):
                    base = after[t:b, l:r, :3].astype(float)
                    noise = np.random.default_rng(20261130 + case * 10 + index).normal(size=base.shape)
                    candidates = []
                    for sigma in np.linspace(0, 1.6, 33):
                        sample = np.clip(np.rint(base + noise * sigma), 0, 255).astype(np.uint8)
                        flat = float((np.max(np.abs(np.diff(sample.astype(float), axis=1)), axis=2) <= 2).mean())
                        candidates.append((abs(flat - targets[case - 1][index]["neighborFlatFraction"]), sigma, sample))
                    _, sigma, sample = min(candidates, key=lambda entry: entry[0])
                    after[t:b, l:r, :3] = sample;sigmas.append(round(float(sigma), 3))
                result = Image.fromarray(after)
            prefix = "anime-detect-" if block in (0, 12) else "anime-"
            name = prefix + f"matched-{case:02}" + ("-clean-control.png" if negative else f"-b{block:02}.png")
            data = reference if negative else fixtures.png(result);key = fixtures.digest(data)
            mask = fixtures.png(fixtures.rectangle_mask(clean.size, regions))
            additions.append({"name": name, "case": f"matched-{case:02}", "width": width, "height": height,
                "negative": negative, "blockSize": block or None, "strength": 1 if block else 0, "boxes": regions,
                "trueRectangles": regions, "controlProbeBoxes": boxes, "transparentBackground": False, "generator": "imagegen",
                "mosaicMethod": "RGB block means plus low-amplitude noise calibrated to flat-neighbor fraction",
                "noiseSigmaByRegion": sigmas, "targetFeatures": targets[case - 1],
                "actualFeatures": [features(np.asarray(result)[t:b, l:r, :3]) for l, t, r, b in boxes],
                "sha256": key, "inputPath": "images/" + key + ".png", "referencePath": "references/" + ref_hash + ".png",
                "referenceSha256": ref_hash, "trueMaskPath": "masks/" + key + ".png", "knownMaskPath": "known-masks/" + key + ".png",
                "_bytes": data, "_reference": reference, "_mask": mask})
    if len({sample["sha256"] for sample in additions}) != 18:raise ValueError("Duplicate generated inputs")
    for sample in additions:
        for field, contents in (("inputPath", sample["_bytes"]), ("referencePath", sample["_reference"]),
                                ("trueMaskPath", sample["_mask"]), ("knownMaskPath", sample["_mask"])):
            path = root / sample[field]
            if not path.exists():path.write_bytes(contents)
        key = sample["sha256"]
        manifest["images"].append({"id": key, "sha256": key, "path": sample["name"], "width": sample["width"], "height": sample["height"], "scene": sample["case"]})
        annotations["samples"][key] = {"provenance": "全新非露骨二次元原图；仅迁移旧样本的标量格纹统计及矩形尺寸位置", "mosaic": {
            "state": "none" if sample["negative"] else "present", "boxCoverage": "complete", "boxes": [{"box": box, "part": "other"} for box in sample["trueRectangles"]]}}
        truth["samples"].append({key: value for key, value in sample.items() if not key.startswith("_")})
    manifest["title"] = "二次元马赛克检测测试集 · 46 张"
    for name, value in (("manifest.json", manifest), (manifest["annotationsFile"], annotations), ("truth.json", truth)):
        fixtures.write_json(root / name, value)
    subsets = json.loads((root / "subsets.json").read_text(encoding="utf-8"))
    subsets.update(matchedAll=[sample["sha256"] for sample in additions], matchedDetection=[sample["sha256"] for sample in additions if sample["name"].startswith("anime-detect-")])
    fixtures.write_json(root / "subsets.json", subsets)
    fixtures.write_json(root / "source-feature-statistics.json", {"kind": "scalar-statistics-only", "regions": [region for case in targets for region in case],
        "limits": "Geometry matches exactly; flat-neighbor ratio is calibrated. Period candidates are uncertain. Color and edge statistics are measured and may differ; no source pixels or anatomical contours are transferred."})
    with (root / "review.csv").open("a", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream)
        for sample in additions:
            for box in sample["trueRectangles"]:writer.writerow([sample["sha256"], json.dumps(box), str(root / sample["inputPath"]), sample["case"], "other", "other"])
    sheet = Image.new("RGB", (3 * 360, 6 * 286), "#faf9f4");draw = ImageDraw.Draw(sheet)
    for case in range(1, 7):
        selected = [sample for sample in additions if sample["case"] == f"matched-{case:02}"]
        selected.sort(key=lambda sample: sample["blockSize"] or 0)
        for column, sample in enumerate(selected):
            with Image.open(io.BytesIO(sample["_bytes"])) as image:picture = image.convert("RGB")
            size = picture.size;picture.thumbnail((352, 252));scale = picture.width / size[0]
            for box in sample["boxes"]:ImageDraw.Draw(picture).rectangle(tuple(round(value * scale) for value in box), outline="#d53b2a", width=2)
            x, y = column * 360 + 4, (case - 1) * 286 + 4;sheet.paste(picture, (x, y));draw.text((x, y + 256), sample["name"], fill="#2b3545")
    sheet.save(root / "matched-preview.png")
    report = fixtures.validate(root);fixtures.write_json(root / "verification.json", report)
    with (root / "README.md").open("a", encoding="utf-8") as stream:
        stream.write("\n## 格纹特征对照扩展\n新增18张：6张全新原图，各有12/15像素格纹和无码对照；原尺寸、7个矩形区域的位置及相邻关系与旧测试一致。\n"
                     "搜索 `anime-detect-` 可选6张12像素打码图与6张无码对照；15像素版本为额外对照。\n"
                     "格纹内细小噪声按旧区域的平坦相邻像素比例校准；原图内容、身体轮廓和透明剪影均未复用。色彩和边缘统计仅记录差异，不声称完全相同。\n"
                     "标量特征及估计限制见 `source-feature-statistics.json`；预览为 `matched-preview.png`。当前总计46张、33张打码、13张无码、56个真值区域。\n")
    print(json.dumps({"added": 18, **report}, ensure_ascii=False))


if __name__ == "__main__":main()
