"""Append precise natural-scene corruption fixtures to the existing safe dataset."""
import argparse
import csv
import importlib.util
import io
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

spec = importlib.util.spec_from_file_location("geometric", Path(__file__).with_name("generate-safe-mosaic-samples.py"))
fixtures = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixtures)
SCENES = {
    "clothing": [[276, 364, 418, 534], [1006, 380, 1154, 562]],
    "signs": [[716, 136, 1024, 232], [192, 632, 352, 706]],
    "objects": [[454, 478, 674, 720], [1080, 494, 1258, 710]],
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path, default=Path(__file__).resolve().parents[1] / "dist-portable/training-datasets/f19ebaa1-403e-559e-87cc-8483d39cf589")
    for scene in SCENES:
        parser.add_argument("--" + scene, type=Path, required=True)
    args = parser.parse_args()
    root = args.dataset.resolve()
    manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
    annotations = json.loads((root / manifest["annotationsFile"]).read_text(encoding="utf-8"))
    truth = json.loads((root / "truth.json").read_text(encoding="utf-8"))
    subsets = json.loads((root / "subsets.json").read_text(encoding="utf-8"))
    if any(image["path"].startswith("natural-") for image in manifest["images"]):
        parser.error("Natural samples already exist; existing dataset was left unchanged")
    additions = []
    for scene, boxes in SCENES.items():
        contents = getattr(args, scene).read_bytes()
        with Image.open(io.BytesIO(contents)) as image:
            clean = image.convert("RGBA")
        width, height = clean.size
        if (width, height) != (1536, 1024):
            raise ValueError("Review region coordinates for the generated image dimensions: " + scene)
        reference_hash = fixtures.digest(contents)
        for block, strength in ((8, 1.0), (12, 1.0), (12, 0.5), (0, 0.0)):
            negative = not block
            regions = [] if negative else boxes
            result = clean if negative else fixtures.corrupt(clean, boxes, block, strength)
            data = contents if negative else fixtures.png(result)
            source_hash = fixtures.digest(data)
            mask = fixtures.png(fixtures.rectangle_mask(clean.size, regions))
            name = "natural-" + scene + ("-clean-control.png" if negative else f"-b{block:02}-s{round(strength*100):03}.png")
            additions.append({"name": name, "case": "natural-" + scene, "width": width, "height": height,
                "negative": negative, "blockSize": block or None, "strength": strength, "boxes": regions,
                "trueRectangles": regions, "transparentBackground": False, "sha256": source_hash,
                "inputPath": "images/" + source_hash + ".png", "referencePath": "references/" + reference_hash + ".png",
                "referenceSha256": reference_hash, "trueMaskPath": "masks/" + source_hash + ".png",
                "knownMaskPath": "known-masks/" + source_hash + ".png", "generator": "imagegen",
                "_input": data, "_reference": contents, "_mask": mask})
            before, after = np.asarray(clean), np.asarray(result)
            masked = np.asarray(fixtures.rectangle_mask(clean.size, regions)) > 0
            assert np.array_equal(before[~masked], after[~masked])
            assert np.array_equal(before[:, :, 3], after[:, :, 3])
    for sample in additions:
        for field, contents in (("inputPath", sample["_input"]), ("referencePath", sample["_reference"]),
                                ("trueMaskPath", sample["_mask"]), ("knownMaskPath", sample["_mask"])):
            path = root / sample[field]
            if not path.exists():
                path.write_bytes(contents)
        key = sample["sha256"]
        manifest["images"].append({"id": key, "sha256": key, "path": sample["name"], "width": sample["width"], "height": sample["height"], "scene": sample["case"]})
        annotations["samples"][key] = {"provenance": "imagegen生成自然场景原图；程序按精确矩形施加马赛克", "mosaic": {
            "state": "none" if sample["negative"] else "present", "boxCoverage": "complete",
            "boxes": [{"box": box, "part": "other"} for box in sample["trueRectangles"]]}}
        truth["samples"].append({key: value for key, value in sample.items() if not key.startswith("_")})
    manifest["title"] = f"非露骨马赛克测试样本 · {len(manifest['images'])} 张"
    truth["kind"] = "safe-mosaic-ground-truth"
    subsets.update({"natural-all": [sample["sha256"] for sample in additions],
                    "natural-core": [sample["sha256"] for sample in additions if sample["blockSize"] == 12 and sample["strength"] == 1],
                    "natural-positive": [sample["sha256"] for sample in additions if not sample["negative"]]})
    for file, value in (("manifest.json", manifest), (manifest["annotationsFile"], annotations), ("truth.json", truth), ("subsets.json", subsets)):
        fixtures.write_json(root / file, value)
    with (root / "review.csv").open("a", newline="", encoding="utf-8") as stream:
        writer = csv.writer(stream)
        for sample in additions:
            for box in sample["trueRectangles"]:
                writer.writerow([sample["sha256"], json.dumps(box), str(root / sample["inputPath"]), sample["case"], "other", "other"])
    preview = Image.new("RGB", (4 * 384, 3 * 284), "#faf9f4")
    draw = ImageDraw.Draw(preview)
    for index, sample in enumerate(additions):
        with Image.open(io.BytesIO(sample["_input"])) as image:
            thumb = image.convert("RGB").resize((384, 256))
        local = ImageDraw.Draw(thumb)
        for box in sample["trueRectangles"]:
            local.rectangle(tuple(round(value / 4) for value in box), outline="#e33b30", width=2)
        x, y = index % 4 * 384, index // 4 * 284
        preview.paste(thumb, (x, y));draw.text((x + 6, y + 261), sample["name"], fill="#243c48")
    preview.save(root / "natural-preview.png")
    report = fixtures.validate(root)
    fixtures.write_json(root / "verification.json", report)
    with (root / "README.md").open("a", encoding="utf-8") as stream:
        stream.write("\n## 自然场景扩展\n\n新增衣物、招牌、物品三类，共12张（9张打码、3张无码对照），原图1536×1024。\n"
                     "搜索 `natural-` 查看全部新增样本；`subsets.json` 的 `natural-core` 为3张强度1、格子12像素的核心图，共6个区域。\n"
                     "新增蒙版与正式标注逐像素一致，区域均归类为其他；原有42张及其标注保持。预览为 `natural-preview.png`。\n"
                     "衣物为无人穿着的外套和毛衣；招牌为咖啡店；物品为相机与杯子，没有人物。原图由内置imagegen生成。\n")
    print(json.dumps({"dataset": str(root), "added": len(additions), **report}, ensure_ascii=False))


if __name__ == "__main__":
    main()
