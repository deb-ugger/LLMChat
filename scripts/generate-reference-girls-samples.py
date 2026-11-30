"""Build mosaic fixtures directly from the user's four reference drawings, without redrawing."""
import argparse
import csv
import importlib.util
import io
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

spec = importlib.util.spec_from_file_location("fixtures", Path(__file__).with_name("generate-safe-mosaic-samples.py"))
fixtures = importlib.util.module_from_spec(spec);spec.loader.exec_module(fixtures)
REFERENCES = {
    "gpt": {"file": "chatgpt-video-style.jpg", "crop": [.30, 0, .71, .30],
            "face": [.445, .115, .565, .185], "fullDetail": [.565, .08, .625, .135], "portraitDetail": [.565, .08, .625, .135]},
    "deepseek": {"file": "deepseek-video-style-2.jpg", "crop": [.28, 0, .68, .30],
                 "face": [.40, .12, .54, .185], "fullDetail": [.56, .49, .63, .54], "portraitDetail": [.555, .095, .595, .13]},
    "grok": {"file": "grok-video-style.jpg", "crop": [.42, .09, .80, .39],
             "face": [.50, .185, .62, .235], "fullDetail": [.20, .125, .32, .225], "portraitDetail": [.62, .12, .67, .17]},
    "claude": {"file": "claude-video-style-2.jpg", "crop": [.31, 0, .70, .31],
               "face": [.435, .08, .565, .125], "fullDetail": [.34, .19, .41, .24], "portraitDetail": [.535, .02, .615, .08]},
}


def pixel_box(box, size):
    width, height = size
    return [round(box[0] * width), round(box[1] * height), round(box[2] * width), round(box[3] * height)]


def prepare(assets):
    samples, sources, clean_checks = [], [], []
    for character, settings in REFERENCES.items():
        raw = (assets / settings["file"]).read_bytes()
        with Image.open(io.BytesIO(raw)) as image:original = image.convert("RGBA")
        source_hash = fixtures.digest(raw)
        sources.append({"character": character, "file": settings["file"], "sha256": source_hash,
                        "size": list(original.size), "aliases": ["codex"] if character == "gpt" else []})
        for view in ("full", "portrait"):
            crop = [0, 0, original.width, original.height] if view == "full" else pixel_box(settings["crop"], original.size)
            clean = original.crop(crop)
            source_boxes = [pixel_box(settings["face"], original.size), pixel_box(settings["fullDetail" if view == "full" else "portraitDetail"], original.size)]
            boxes = [[l - crop[0], t - crop[1], r - crop[0], b - crop[1]] for l, t, r, b in source_boxes]
            for l, t, r, b in boxes:
                if not 0 <= l < r <= clean.width or not 0 <= t < b <= clean.height:raise ValueError("Review region coordinates: " + character + "/" + view)
                if np.asarray(clean)[t:b, l:r, :3].std() < 1:raise ValueError("Mask contains no useful source detail: " + character + "/" + view)
            reference = fixtures.png(clean)
            with Image.open(io.BytesIO(reference)) as decoded:
                equal = np.array_equal(np.asarray(decoded.convert("RGBA")), np.asarray(original)[crop[1]:crop[3], crop[0]:crop[2]])
            if not equal:raise ValueError("Clean reference pixels changed")
            clean_checks.append({"character": character, "view": view, "sourceCrop": crop, "pixelsEqualToSource": equal})
            for block, strength in ((12, 1.0), (8, 1.0), (12, .5), (0, 0.0)):
                negative = not block;regions = [] if negative else boxes
                result = clean if negative else fixtures.corrupt(clean, boxes, block, strength)
                prefix = "ref-detect-" if negative or block == 12 and strength == 1 else "ref-"
                suffix = "-clean-control.png" if negative else f"-b{block:02}" + ("-s050" if strength == .5 else "") + ".png"
                data = reference if negative else fixtures.png(result)
                mask = fixtures.png(fixtures.rectangle_mask(clean.size, regions))
                samples.append({"name": prefix + character + "-" + view + suffix, "case": character + "-" + view,
                    "character": character, "view": view, "sourceReference": settings["file"], "sourceReferenceSha256": source_hash,
                    "sourceCrop": crop, "cleanPixelsEqualToSource": True, "width": clean.width, "height": clean.height,
                    "negative": negative, "blockSize": block or None, "strength": strength, "boxes": regions,
                    "trueRectangles": regions, "controlProbeBoxes": boxes, "transparentBackground": False,
                    "generator": "provided-reference-exact-pixels", "bytes": data, "reference": reference, "mask": mask, "knownMask": mask})
    if len({fixtures.digest(sample["bytes"]) for sample in samples}) != 32:raise ValueError("Duplicate reference fixtures")
    return samples, sources, clean_checks


def preview(path, samples, sources_only=False):
    sheet = Image.new("RGB", ((2 if sources_only else 4) * 280, (4 if sources_only else 8) * 348), "#f8f7f2");draw = ImageDraw.Draw(sheet)
    for row, (character, view) in enumerate((character, view) for character in REFERENCES for view in ("full", "portrait")):
        selected = [sample for sample in samples if sample["character"] == character and sample["view"] == view]
        selected.sort(key=lambda sample: (not sample["negative"], sample["blockSize"] or 0, -sample["strength"]))
        for column, sample in enumerate(selected):
            if sources_only and column > 0:continue
            with Image.open(io.BytesIO(sample["bytes"])) as image:picture = image.convert("RGB")
            scale = min(272 / picture.width, 312 / picture.height)
            picture.thumbnail((272, 312));local = ImageDraw.Draw(picture)
            boxes = sample["controlProbeBoxes"] if sources_only else sample["boxes"]
            for box in boxes:local.rectangle(tuple(round(value * scale) for value in box), outline="#d63e2f", width=2)
            x, y = (row % 2 if sources_only else column) * 280 + 4, (row // 2 if sources_only else row) * 348 + 4
            sheet.paste(picture, (x, y));draw.text((x, y + 317), sample["name"].replace("ref-detect-", "").replace("ref-", "").replace(".png", ""), fill="#253647")
    sheet.save(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__);project = Path(__file__).resolve().parents[1]
    parser.add_argument("--assets", type=Path, default=Path("C:/Users/huangyuhang/.cursor/projects/e-Cursor-Project-LLMChat/assets"))
    parser.add_argument("--output", type=Path, default=project / "dist-portable/training-datasets/f19ebaa1-403e-559e-87cc-8483d39cf589")
    parser.add_argument("--check-only", action="store_true")
    parser.add_argument("--qa-directory", type=Path)
    args = parser.parse_args();samples, sources, clean_checks = prepare(args.assets)
    if args.qa_directory:
        args.qa_directory.mkdir(parents=True, exist_ok=True);preview(args.qa_directory / "source-qa.png", samples, True)
    if args.check_only:
        print(json.dumps({"sources": len(sources), "cleanViews": len(clean_checks), "samples": len(samples), "cleanPixelsEqualToSource": all(check["pixelsEqualToSource"] for check in clean_checks)}))
        return
    root = args.output.resolve()
    if root.exists() and any(root.iterdir()):parser.error("Output is not empty; remove only the explicitly selected old dataset first")
    fixtures.export_dataset(root, samples, "参考图AI娘检测集 · GPT/DeepSeek/Grok/Claude · 32张")
    manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"));manifest.update(annotationsFile="annotations.work.json", imageStorage="copied")
    truth = json.loads((root / "truth.json").read_text(encoding="utf-8"));truth["kind"] = "reference-ai-girls-ground-truth"
    annotations = {"version": 1, "samples": {}};rows = [["sample", "box", "image_path", "scene", "suggested_part", "corrected_part"]]
    for sample in truth["samples"]:
        key = sample["sha256"]
        annotations["samples"][key] = {"provenance": "用户参考图原像素；仅PNG编码、矩形裁切与局部马赛克；未重画", "mosaic": {
            "state": "none" if sample["negative"] else "present", "boxCoverage": "complete", "boxes": [{"box": box, "part": "other"} for box in sample["trueRectangles"]]}}
        for box in sample["trueRectangles"]:rows.append([key, json.dumps(box), str(root / sample["inputPath"]), sample["case"], "other", "other"])
    for file, value in (("manifest.json", manifest), ("annotations.work.json", annotations), ("truth.json", truth)):
        fixtures.write_json(root / file, value)
    (root / "annotations.json").unlink()
    with (root / "review.csv").open("w", encoding="utf-8", newline="") as stream:csv.writer(stream).writerows(rows)
    records = truth["samples"]
    fixtures.write_json(root / "subsets.json", {"version": 1, "detection": [sample["sha256"] for sample in records if sample["name"].startswith("ref-detect-")],
        "core": [sample["sha256"] for sample in records if sample["blockSize"] == 12 and sample["strength"] == 1],
        "portraits": [sample["sha256"] for sample in records if sample["view"] == "portrait"],
        "fullbody": [sample["sha256"] for sample in records if sample["view"] == "full"], "all": [sample["sha256"] for sample in records]})
    fixtures.write_json(root / "generation.json", {"imagegenUsed": False, "characters": ["gpt", "deepseek", "grok", "claude"],
        "aliases": {"codex": "gpt"}, "sources": sources, "cleanReferenceChecks": clean_checks,
        "operations": ["JPEG decode to lossless PNG", "exact rectangular portrait crop", "bounded RGB block means"], "referenceFilesModified": False})
    preview(root / "preview.png", samples)
    report = fixtures.validate(root);report.update(cleanReferencePixelEqualityChecks=len(clean_checks), detectionImages=16, detectionRegions=16)
    fixtures.write_json(root / "verification.json", report)
    (root / "README.md").write_text("""# 参考图 AI 娘马赛克检测集

四位按用户确认：GPT（这里的Codex也指GPT）、DeepSeek、Grok、Claude。
直接使用用户提供的 `chatgpt-video-style.jpg`、`deepseek-video-style-2.jpg`、`grok-video-style.jpg`、`claude-video-style-2.jpg`。
没有模型重画、重设角色、改配色或替换服装。全身基准为原图JPEG解码后的无损PNG；特写仅矩形裁切，不放大补画细节。
原图文件不修改。8个干净视图均与对应原图/裁切区域逐像素一致，证明见 `generation.json` 与 `verification.json`。

共32张：四位各全身和特写两种视图，每个视图含8像素格、12像素格、12像素半强度格及无码对照。24张打码、8张无码、48个真值区域。
搜索 `ref-detect-` 或使用 `subsets.json` 的 `detection`：8张12像素打码图和8张无码对照，共16张、16个区域。
`images/` 为输入；`references/` 为8个干净基准；`masks/`、`known-masks/` 为精确二值蒙版（白255为打码，黑0为背景）。
正式标注在 `annotations.work.json`、`review.csv`；对应关系、角色、视图和裁切坐标见 `truth.json`。
坐标为原图像素 `[left, top, right, bottom)`。标注类别均为其他。红框只在预览中显示，不写入测试输入。
当前参考图均为白底不透明图片；本集不额外去背景或伪造透明度。参考形象为用户指定的非官方拟人美术，数据集用于对应检测与图像处理测试。
""", encoding="utf-8")
    print(json.dumps({"dataset": str(root), **report}, ensure_ascii=False))


if __name__ == "__main__":main()
