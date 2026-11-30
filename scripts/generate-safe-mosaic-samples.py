"""Generate deterministic non-person mosaic fixtures and LLMChat manifests.

Requires numpy and Pillow. Original images, true corruption masks and known-box
masks are exported separately. No external images or model weights are used.
"""
import argparse
import csv
import hashlib
import io
import json
import shutil
import uuid
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont


CASES = [
    (1280, 720, [[486, 265, 604, 377]]),
    (1280, 720, [[651, 393, 777, 517]]),
    (800, 600, [[276, 177, 383, 398]]),
    (800, 600, [[368, 39, 427, 186], [369, 191, 429, 246]]),
    (800, 600, [[380, 173, 423, 245]]),
    (800, 600, [[399, 221, 495, 312]]),
]
BLOCKS = (6, 12)
STRENGTHS = (1.0, .5, .25)


def png(image):
    buffer = io.BytesIO()
    image.save(buffer, "PNG")
    return buffer.getvalue()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def actual_rectangles(case, boxes):
    result = [list(box) for box in boxes]
    if case == 1:
        left, top, right, bottom = result[0]
        result[0] = [left + 12, top + 10, right - 15, bottom - 10]
    if case == 4:
        left, top, right, bottom = result[0]
        result[0] = [left + 4, top + 44, right - 4, bottom]
    return result


def clean_scene(case, seed):
    width, height, boxes = CASES[case - 1]
    yy, xx = np.mgrid[:height, :width]
    pixels = np.empty((height, width, 4), np.uint8)
    pixels[:, :, 0] = np.clip(24 + xx / width * 28 + 4 * np.sin(yy / 31), 0, 255)
    pixels[:, :, 1] = np.clip(53 + yy / height * 30 + 5 * np.cos(xx / 41), 0, 255)
    pixels[:, :, 2] = np.clip(78 + xx / width * 22, 0, 255)
    pixels[:, :, 3] = 255 if case <= 2 else 0
    image = Image.fromarray(pixels, "RGBA")
    draw = ImageDraw.Draw(image)
    # Only rectangular panels, plots and circuit-like texture; no person shapes.
    for index in range(7):
        x = 45 + index * (width - 90) // 7
        draw.rounded_rectangle((x, height - 115, x + 65, height - 45), radius=8,
                               fill=(43, 106, 118, 180 if case > 2 else 255), outline=(98, 181, 185, 255), width=2)
    left = max(0, min(box[0] for box in boxes) - 80)
    top = max(0, min(box[1] for box in boxes) - 55)
    right = min(width, max(box[2] for box in boxes) + 80)
    bottom = min(height, max(box[3] for box in boxes) + 55)
    draw.rounded_rectangle((left, top, right, bottom), radius=15, fill=(224, 235, 240, 255),
                           outline=(65, 137, 151, 255), width=3)
    draw.text((left + 12, top + 8), f"GEOMETRIC PANEL {case:02}", fill=(32, 74, 98, 255))
    rng = np.random.default_rng(seed + case)
    pixels = np.array(image)
    for region, (l, t, r, b) in enumerate(boxes):
        y, x = np.mgrid[t:b, l:r]
        amplitude = 12 if case == 6 else 10 if case == 4 and region == 1 else 34
        waves = np.sin((x + y * .65) / 2.7) + .7 * np.cos((y - x * .4) / 4.1)
        fine = ((x + 2 * y) % 7 == 0) * .7 + rng.normal(0, .055, (b - t, r - l))
        for channel, center in enumerate((73, 137, 173)):
            pixels[t:b, l:r, channel] = np.clip(center + amplitude * (waves * .4 + fine + channel * .06), 0, 255)
        pixels[t:b, l:r, 3] = 255
    return Image.fromarray(pixels, "RGBA")


def corrupt(clean, rectangles, block, strength):
    before = np.asarray(clean)
    after = before.copy()
    for left, top, right, bottom in rectangles:
        for y in range(top, bottom, block):
            for x in range(left, right, block):
                stop_y, stop_x = min(bottom, y + block), min(right, x + block)
                patch = before[y:stop_y, x:stop_x, :3].astype(np.float64)
                color = np.rint(patch.mean(axis=(0, 1)))
                after[y:stop_y, x:stop_x, :3] = np.clip(np.rint(patch * (1 - strength) + color * strength), 0, 255).astype(np.uint8)
    return Image.fromarray(after, "RGBA")


def rectangle_mask(size, rectangles):
    width, height = size
    pixels = np.zeros((height, width), np.uint8)
    for left, top, right, bottom in rectangles:
        pixels[top:bottom, left:right] = 255
    return Image.fromarray(pixels, "L")


def export_dataset(directory, samples, title):
    for folder in ("images", "references", "masks", "known-masks"):
        (directory / folder).mkdir(parents=True, exist_ok=True)
    manifest = {"version": 1, "kind": "llmchat-image-sample-set", "title": title,
                "purposes": ["mosaic"], "annotationsFile": "annotations.json", "images": []}
    annotations = {"version": 1, "samples": {}}
    truth = {"version": 1, "kind": "procedural-geometric-mosaic-truth", "samples": []}
    hashes = set()
    for sample in samples:
        name, data, reference = sample["name"], sample["bytes"], sample["reference"]
        source_hash, reference_hash = digest(data), digest(reference)
        if source_hash in hashes:
            raise ValueError("Fixtures unexpectedly duplicate: " + name)
        hashes.add(source_hash)
        for path, contents in ((directory / "images" / (source_hash + ".png"), data),
                               (directory / "references" / (reference_hash + ".png"), reference),
                               (directory / "masks" / (source_hash + ".png"), sample["mask"]),
                               (directory / "known-masks" / (source_hash + ".png"), sample["knownMask"])):
            if not path.exists():
                path.write_bytes(contents)
        manifest["images"].append({"id": source_hash, "sha256": source_hash, "path": name,
                                    "width": sample["width"], "height": sample["height"], "scene": "geometric-" + str(sample["case"])})
        annotations["samples"][source_hash] = {"provenance": "程序合成的非人物图案；无需外部图片", "mosaic": {
            "state": "present" if sample["boxes"] else "none", "boxes": sample["boxes"], "boxCoverage": "complete"}}
        truth["samples"].append({key: value for key, value in sample.items() if key not in ("bytes", "reference", "mask", "knownMask")}
                                 | {"sha256": source_hash, "inputPath": "images/" + source_hash + ".png",
                                    "referencePath": "references/" + reference_hash + ".png", "referenceSha256": reference_hash,
                                    "trueMaskPath": "masks/" + source_hash + ".png", "knownMaskPath": "known-masks/" + source_hash + ".png"})
    write_json(directory / "manifest.json", manifest)
    write_json(directory / "annotations.json", annotations)
    write_json(directory / "truth.json", truth)
    return manifest


def validate(directory):
    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
    annotations = json.loads((directory / manifest["annotationsFile"]).read_text(encoding="utf-8"))["samples"]
    samples = json.loads((directory / "truth.json").read_text(encoding="utf-8"))["samples"]
    by_hash = {sample["sha256"]: sample for sample in samples}
    positives = negatives = boxes = 0
    for image in manifest["images"]:
        key = image["sha256"]
        data = (directory / "images" / (key + ".png")).read_bytes()
        assert digest(data) == key
        sample = by_hash[key]
        source = np.asarray(Image.open(directory / sample["referencePath"]).convert("RGBA"))
        actual = np.asarray(Image.open(io.BytesIO(data)).convert("RGBA"))
        mask = np.asarray(Image.open(directory / sample["trueMaskPath"])) > 0
        known = np.asarray(Image.open(directory / sample["knownMaskPath"])) > 0
        assert actual.shape == (image["height"], image["width"], 4)
        assert np.array_equal(source[:, :, 3], actual[:, :, 3]), "Alpha changed"
        assert np.array_equal(source[~mask], actual[~mask]), "Changes outside true mask"
        assert not np.any(mask & ~known), "Known boxes do not cover all corruption"
        assert digest((directory / sample["referencePath"]).read_bytes()) == sample["referenceSha256"]
        regions = [value["box"] if isinstance(value, dict) else value for value in annotations[key]["mosaic"]["boxes"]]
        for left, top, right, bottom in regions:
            assert 0 <= left < right <= image["width"] and 0 <= top < bottom <= image["height"]
        assert np.array_equal(np.asarray(rectangle_mask((image["width"], image["height"]), regions)) > 0, mask), "Annotation differs from true mask"
        if sample["negative"]:
            negatives += 1
            assert not regions and not mask.any() and np.array_equal(source, actual)
        else:
            positives += 1
            assert regions and mask.any() and np.any(source != actual)
        boxes += len(regions)
    return {"images": len(samples), "positives": positives, "negativeControls": negatives, "knownBoxes": boxes,
            "checks": ["PNG hash", "dimensions", "box bounds", "annotation equals true mask", "reference hash", "alpha preserved", "outside-mask unchanged", "negative controls unchanged"]}


def previews(directory, samples, core):
    font = ImageFont.load_default(size=16)
    sheet = Image.new("RGB", (7 * 180, 6 * 150), "#f8f8f5")
    draw = ImageDraw.Draw(sheet)
    for case in range(1, 7):
        selected = [sample for sample in samples if sample["case"] == case]
        for column, sample in enumerate(selected):
            picture = Image.open(io.BytesIO(sample["bytes"])).convert("RGBA")
            back = Image.new("RGBA", picture.size, (223, 230, 233, 255));back.alpha_composite(picture)
            thumbnail = back.convert("RGB");thumbnail.thumbnail((172, 114))
            x, y = column * 180 + 4, (case - 1) * 150 + 4
            sheet.paste(thumbnail, (x, y));draw.text((x, y + 116), sample["name"].removesuffix(".png"), fill="#153c50", font=font)
    sheet.save(directory / "preview.png")
    regions = Image.new("RGB", (1000, 600), "#f8f8f5");draw = ImageDraw.Draw(regions)
    index = 0
    for sample in core:
        picture = Image.open(io.BytesIO(sample["bytes"])).convert("RGB")
        for number, box in enumerate(sample["boxes"]):
            x, y = index % 4 * 250 + 10, index // 4 * 300 + 32
            crop = picture.crop(box);scale = min(220 / crop.width, 230 / crop.height)
            crop = crop.resize((round(crop.width * scale), round(crop.height * scale)), Image.Resampling.NEAREST)
            regions.paste(crop, (x, y));draw.rectangle((x, y, x + crop.width, y + crop.height), outline="#d14a34", width=2)
            draw.text((x, y - 25), f"Case {sample['case']} / box {number+1}: {box[2]-box[0]} x {box[3]-box[1]}", fill="#153c50", font=font)
            index += 1
    regions.save(directory / "regions-preview.png")


def finalize_dataset(directory):
    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
    truth = json.loads((directory / "truth.json").read_text(encoding="utf-8"))
    annotations = {"version": 1, "samples": {}}
    rows = [["sample", "box", "image_path", "scene", "suggested_part", "corrected_part"]]
    core_ids = []
    for sample in truth["samples"]:
        key = sample["sha256"]
        sample["inputPath"] = "images/" + key + ".png"
        # Known comparison boxes may be larger; only actual corruption is truth.
        annotations["samples"][key] = {"provenance": "程序合成的非人物几何图案；坐标来自打码操作真值", "mosaic": {
            "state": "none" if sample["negative"] else "present", "boxCoverage": "complete",
            "boxes": [{"box": box, "part": "other"} for box in sample["trueRectangles"]]}}
        for box in sample["trueRectangles"]:
            rows.append([key, json.dumps(box), str(directory / sample["inputPath"]),
                         "geometric-" + str(sample["case"]), "other", "other"])
        if sample["blockSize"] == 12 and sample["strength"] == 1:
            core_ids.append(key)
    manifest.update(annotationsFile="annotations.work.json", imageStorage="copied")
    write_json(directory / "manifest.json", manifest)
    write_json(directory / "annotations.work.json", annotations)
    write_json(directory / "truth.json", truth)
    write_json(directory / "subsets.json", {"version": 1, "core6": core_ids})
    with (directory / "review.csv").open("w", newline="", encoding="utf-8") as stream:
        csv.writer(stream).writerows(rows)
    verification = validate(directory)
    write_json(directory / "verification.json", verification)
    # These are redundant delivery copies, not clean references or masks.
    for name in ("input", "core6"):
        path = (directory / name).resolve()
        if path.parent != directory or path.is_symlink():
            raise ValueError("Unexpected duplicate directory: " + str(path))
        if path.exists():
            shutil.rmtree(path)
    (directory / "annotations.json").unlink(missing_ok=True)
    (directory / "README.md").write_text("""# 非人物几何马赛克数据集

- 单个受管数据集：42张，36张有码、6张无码，42个实际打码区域；所有区域标注为“其他”。
- `manifest.json` 与 `annotations.work.json` 为程序直接读取的清单和可编辑标注，`review.csv` 保存区域类别。
- 坐标使用原图像素 `[left, top, right, bottom)`，左上包含，右下不包含。
- `images/` 为唯一的输入图；`references/` 为6张未打码原图，用作真值，不是备份。
- `masks/` 是真实打码区域的单通道PNG：白色255为打码，黑色0为背景。无码对照蒙版全黑。
- 正式标注与 `masks/` 的白色区域完全一致。`known-masks/` 和 `truth.json` 的 `boxes` 是原来的较大对照框，不用作实际区域真值。
- `truth.json` 为每张输入记录原图、真实蒙版、对照蒙版、格子尺寸、强度和透明背景；`trueRectangles` 为准确区域。
- `subsets.json` 的 `core6` 列出6张核心图的SHA256，合计7个区域，不另存图片副本。
- 前两个场景1280×720，其余800×600；格子6或12像素，打码强度1、0.5、0.25；场景4下框和6为低对比度。
- 画面为纯数学纹理和几何图形，没有人物。场景3至6有透明背景，打码不改变透明通道。
- `verification.json` 记录标注与蒙版一致、框外像素不变、透明通道不变等校验结果。
""", encoding="utf-8")
    return verification


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    dataset_id = str(uuid.uuid5(uuid.NAMESPACE_URL, "llmchat:safe-geometric-mosaic-v1:20261130"))
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parents[1] / "dist-portable/training-datasets" / dataset_id)
    parser.add_argument("--finalize-existing", action="store_true", help="Convert an existing generated dataset without regenerating images")
    parser.add_argument("--seed", type=int, default=20261130)
    args = parser.parse_args();directory = args.output.resolve()
    if args.finalize_existing:
        print(json.dumps({"directory": str(directory), **finalize_dataset(directory)}, ensure_ascii=False))
        return
    if directory.exists() and any(directory.iterdir()):
        parser.error("Output directory is not empty; choose a new directory")
    directory.mkdir(parents=True, exist_ok=True)
    samples = []
    for case, (width, height, boxes) in enumerate(CASES, 1):
        clean = clean_scene(case, args.seed);reference = png(clean)
        true_rectangles = actual_rectangles(case, boxes)
        mask = png(rectangle_mask(clean.size, true_rectangles));known_mask = png(rectangle_mask(clean.size, boxes))
        for block in BLOCKS:
            for strength in STRENGTHS:
                samples.append({"name": f"safe-{case:02}-b{block:02}-s{round(strength*100):03}.png", "case": case,
                                "width": width, "height": height, "seed": args.seed + case, "negative": False,
                                "blockSize": block, "strength": strength, "boxes": boxes, "trueRectangles": true_rectangles,
                                "bytes": png(corrupt(clean, true_rectangles, block, strength)), "reference": reference,
                                "mask": mask, "knownMask": known_mask, "transparentBackground": case > 2})
        empty = png(rectangle_mask(clean.size, []))
        samples.append({"name": f"safe-{case:02}-clean-control.png", "case": case, "width": width, "height": height,
                        "seed": args.seed + case, "negative": True, "blockSize": None, "strength": 0, "boxes": [],
                        "trueRectangles": [], "bytes": reference, "reference": reference, "mask": empty,
                        "knownMask": empty, "transparentBackground": case > 2})
    core = [sample for sample in samples if sample["blockSize"] == 12 and sample["strength"] == 1]
    export_dataset(directory, samples, "非人物几何马赛克回归样本 · 42 张")
    previews(directory, samples, core)
    verification = finalize_dataset(directory)
    print(json.dumps({"directory": str(directory), **verification}, ensure_ascii=False))


if __name__ == "__main__":
    main()
