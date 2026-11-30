"""Generate deterministic non-person mosaic fixtures and LLMChat manifests.

Requires numpy and Pillow. Original images, true corruption masks and known-box
masks are exported separately. No external images or model weights are used.
"""
import argparse
import hashlib
import io
import json
import shutil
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
    for folder in ("images", "input", "references", "masks", "known-masks"):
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
                               (directory / "input" / name, data),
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
                                 | {"sha256": source_hash, "inputPath": "input/" + name,
                                    "referencePath": "references/" + reference_hash + ".png", "referenceSha256": reference_hash,
                                    "trueMaskPath": "masks/" + source_hash + ".png", "knownMaskPath": "known-masks/" + source_hash + ".png"})
    write_json(directory / "manifest.json", manifest)
    write_json(directory / "annotations.json", annotations)
    write_json(directory / "truth.json", truth)
    return manifest


def validate(directory):
    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
    annotations = json.loads((directory / "annotations.json").read_text(encoding="utf-8"))["samples"]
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
        regions = annotations[key]["mosaic"]["boxes"]
        for left, top, right, bottom in regions:
            assert 0 <= left < right <= image["width"] and 0 <= top < bottom <= image["height"]
        if sample["negative"]:
            negatives += 1
            assert not regions and not mask.any() and np.array_equal(source, actual)
        else:
            positives += 1
            assert regions and mask.any() and np.any(source != actual)
        boxes += len(regions)
    return {"images": len(samples), "positives": positives, "negativeControls": negatives, "knownBoxes": boxes,
            "checks": ["PNG hash", "dimensions", "box bounds", "reference hash", "alpha preserved", "outside-mask unchanged", "negative controls unchanged"]}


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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parents[1] / "dist-portable/image-sample-sets/safe-geometric-mosaic-v1")
    parser.add_argument("--seed", type=int, default=20261130)
    args = parser.parse_args();directory = args.output.resolve()
    if directory.exists() and any(directory.iterdir()):
        parser.error("Output directory is not empty; choose a new directory")
    if directory.with_suffix(".zip").exists():
        parser.error("Output ZIP already exists; choose a new directory")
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
    export_dataset(directory / "core6", core, "非人物几何马赛克核心样本 · 6 张 7 框")
    previews(directory, samples, core)
    verification = {"seed": args.seed, "full": validate(directory), "core6": validate(directory / "core6")}
    write_json(directory / "verification.json", verification)
    (directory / "README.md").write_text("""# 非人物几何马赛克样本

- 核心集：`core6/manifest.json`，6 张、7 个已有框；可先按与之前相同的规模比较。
- 完整集：`manifest.json`，36 张打码样本和6张未打码对照，共42张。
- 两个数据集均兼容 LLMChat 的图片样本集格式。选择清单加载，或从 `input/`、`core6/input/` 自由添加具名 PNG。
- `references/` 是未打码原图；`masks/` 是实际施加打码变换的区域；`known-masks/` 是已有框范围；对应关系和参数见 `truth.json`。
- 画面尺寸：前两个基础场景1280×720，其余800×600。已知框依次为118×112、126×124、107×221、相邻的59×147和60×55、43×72、96×91。
- 格子尺寸为6或12原图像素，打码强度1、0.5或0.25。同一基础场景使用同一未打码原图，便于控制对照。
- 场景3至6有透明背景和半透明几何装饰；区域内透明通道保持不变。场景4下框及场景6使用较低对比度纹理。
- 场景1及场景4上框的实际打码区域小于已有框，用于区分“框画大”和“改动不足”。实际区域使用简单矩形，不借用人物、身体或原始图像的轮廓。
- 所有内容由数学纹理和几何图形合成，没有人物或外部图像。阴性对照未施加打码，但本身可有规则纹理，用于观察误报。
- 真值掩模记录变换作用的范围，不表示范围内每个像素一定变化。变化外接边界也不等同于修复覆盖率。
- 可用于裁剪、回贴、透明通道和差分的客观回归；语义内容不同，检测命中率不能直接等同于其他场景。
- 自动检查结果见 `verification.json`；全图和区域预览分别为 `preview.png`、`regions-preview.png`。
""", encoding="utf-8")
    archive = shutil.make_archive(str(directory), "zip", root_dir=directory.parent, base_dir=directory.name)
    print(json.dumps({"directory": str(directory), "zip": archive, **verification}, ensure_ascii=False))


if __name__ == "__main__":
    main()
