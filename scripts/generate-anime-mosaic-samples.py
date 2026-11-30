"""Build non-explicit anime fixtures with precise corruption truth and controls."""
import argparse
import csv
import importlib.util
import io
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

spec = importlib.util.spec_from_file_location("fixtures", Path(__file__).with_name("generate-safe-mosaic-samples.py"))
fixtures = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixtures)
SCENES = {
    "portrait-silver": [[.53, .31, .69, .42], [.75, .18, .87, .29]],
    "portrait-dark": [[.51, .32, .69, .43], [.70, .46, .78, .54]],
    "portrait-transparent": [[.35, .39, .48, .46], [.54, .82, .64, .89]],
    "adventurer": [[.32, .195, .36, .265], [.36, .35, .42, .45]],
    "street": [[.18, .35, .23, .43], [.62, .08, .76, .20]],
    "room": [[.69, .49, .74, .56], [.28, .60, .40, .72]],
    "cafe": [[.73, .68, .86, .80], [.68, .08, .81, .16]],
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parents[1] / "dist-portable/training-datasets/f19ebaa1-403e-559e-87cc-8483d39cf589")
    parser.add_argument("--source", action="append", required=True, help="scene=clean generated PNG")
    parser.add_argument("--check-only", action="store_true")
    args = parser.parse_args()
    sources = dict(value.split("=", 1) for value in args.source)
    if set(sources) != set(SCENES):
        parser.error("Provide exactly one source for each scene: " + ", ".join(SCENES))
    samples = []
    for scene, normalized in SCENES.items():
        reference = Path(sources[scene]).read_bytes()
        with Image.open(io.BytesIO(reference)) as image:
            clean = image.convert("RGBA")
        width, height = clean.size
        boxes = [[round(l * width), round(t * height), round(r * width), round(b * height)] for l, t, r, b in normalized]
        before = np.asarray(clean)
        for box in boxes:
            l, t, r, b = box
            assert 0 <= l < r <= width and 0 <= t < b <= height
            assert before[t:b, l:r, 3].any(), "Mask must cover visible content"
        for block, strength in ((12, 1.0), (8, 1.0), (12, .5), (0, 0.0)):
            negative = not block
            regions = [] if negative else boxes
            result = clean if negative else fixtures.corrupt(clean, boxes, block, strength)
            data = reference if negative else fixtures.png(result)
            mask = fixtures.png(fixtures.rectangle_mask(clean.size, regions))
            prefix = "anime-core-" if scene.startswith("portrait-") and block == 12 and strength == 1 else "anime-"
            name = prefix + scene + ("-clean-control.png" if negative else f"-b{block:02}-s{round(strength*100):03}.png")
            after = np.asarray(result)
            selected = np.asarray(fixtures.rectangle_mask(clean.size, regions)) > 0
            assert np.array_equal(before[~selected], after[~selected])
            assert np.array_equal(before[:, :, 3], after[:, :, 3])
            if not negative:assert np.any(before != after)
            samples.append({"name": name, "case": scene, "width": width, "height": height, "negative": negative,
                "blockSize": block or None, "strength": strength, "boxes": regions, "trueRectangles": regions,
                "transparentBackground": bool(np.any(before[:, :, 3] < 255)), "generator": "imagegen",
                "bytes": data, "reference": reference, "mask": mask, "knownMask": mask})
    assert len({fixtures.digest(sample["bytes"]) for sample in samples}) == len(samples)
    if args.check_only:
        print(json.dumps({"sources": len(sources), "samples": len(samples), "coreImages": 3, "coreRegions": 6}))
        return
    root = args.output.resolve()
    if root.exists() and any(root.iterdir()):
        parser.error("Output is not empty; remove the explicitly selected old generated dataset first")
    fixtures.export_dataset(root, samples, "二次元马赛克测试集 · 特写与场景 · 28 张")
    manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
    manifest.update(annotationsFile="annotations.work.json", imageStorage="copied")
    truth = json.loads((root / "truth.json").read_text(encoding="utf-8"))
    truth["kind"] = "anime-mosaic-ground-truth"
    annotations = {"version": 1, "samples": {}}
    rows = [["sample", "box", "image_path", "scene", "suggested_part", "corrected_part"]]
    for sample in truth["samples"]:
        key = sample["sha256"]
        annotations["samples"][key] = {"provenance": "imagegen生成非露骨二次元原图；马赛克区域由程序精确记录", "mosaic": {
            "state": "none" if sample["negative"] else "present", "boxCoverage": "complete",
            "boxes": [{"box": box, "part": "other"} for box in sample["trueRectangles"]]}}
        for box in sample["trueRectangles"]:
            rows.append([key, json.dumps(box), str(root / sample["inputPath"]), sample["case"], "other", "other"])
    for file, value in (("manifest.json", manifest), ("annotations.work.json", annotations), ("truth.json", truth)):
        fixtures.write_json(root / file, value)
    (root / "annotations.json").unlink()
    with (root / "review.csv").open("w", encoding="utf-8", newline="") as stream:
        csv.writer(stream).writerows(rows)
    fixtures.write_json(root / "subsets.json", {"version": 1,
        "core": [sample["sha256"] for sample in truth["samples"] if sample["name"].startswith("anime-core-")],
        "portraits": [sample["sha256"] for sample in truth["samples"] if sample["case"].startswith("portrait-")],
        "scenes": [sample["sha256"] for sample in truth["samples"] if not sample["case"].startswith("portrait-")]})
    sheet = Image.new("RGB", (4 * 280, 7 * 280), "#f7f6f1")
    draw = ImageDraw.Draw(sheet)
    for row, scene in enumerate(SCENES):
        selected = [sample for sample in samples if sample["case"] == scene]
        selected.sort(key=lambda sample: (not sample["negative"], {8: 0, 12: 1}.get(sample["blockSize"], -1), -sample["strength"]))
        for column, sample in enumerate(selected):
            with Image.open(io.BytesIO(sample["bytes"])) as image:
                photo = Image.new("RGBA", image.size, "#e6e9ed");photo.alpha_composite(image.convert("RGBA"))
            picture = photo.convert("RGB");picture.thumbnail((272, 248))
            scale = picture.width / photo.width
            local = ImageDraw.Draw(picture)
            for box in sample["boxes"]:local.rectangle(tuple(round(value * scale) for value in box), outline="#de432e", width=2)
            x, y = column * 280 + 4, row * 280 + 4
            sheet.paste(picture, (x, y));draw.text((x, y + 252), sample["name"].replace("anime-", "", 1).replace(".png", ""), fill="#233949")
    sheet.save(root / "preview.png")
    report = fixtures.validate(root)
    report.update(coreImages=3, coreRegions=6, transparentImages=sum(sample["transparentBackground"] for sample in samples))
    fixtures.write_json(root / "verification.json", report)
    (root / "README.md").write_text("""# 二次元马赛克测试集

共28张：21张打码图片、7张无码对照，42个实际打码区域。全部非露骨。
三张简洁人物特写为主要子集，另有公会、街道、书房人物场景及咖啡店背景。
搜索 `anime-core-` 可选出3张人物特写核心图，共6个区域；完整特写子集12张，补充场景16张。

`images/` 为输入图；`references/` 为7张干净原图真值；`masks/` 和 `known-masks/` 为精确PNG蒙版。
蒙版白色255为打码范围、黑色0为背景。正式标注与蒙版一致，无码对照蒙版全黑，区域分类均为其他。
坐标按原图像素 `[left, top, right, bottom)` 记录；关系见 `truth.json`，子集见 `subsets.json`。
格子大小8或12像素，强度1或0.5；透明立绘保留原始透明通道。
原图由内置imagegen生成，完整提示词见 `generation.json`。预览红框仅出现在 `preview.png`，输入图没有红框。
程序直接读取 `manifest.json`、`annotations.work.json`、`review.csv`；验证结果见 `verification.json`。
这些样本用于非露骨二次元回归，检测命中和重绘质量需要分别评估。
""", encoding="utf-8")
    print(json.dumps({"dataset": str(root), **report}, ensure_ascii=False))


if __name__ == "__main__":
    main()
