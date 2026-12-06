"""Check the style worker's mixed-model dispatch and final compositing."""
import asyncio
import base64
import io
import json
import runpy
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import numpy as np
from PIL import Image, ImageDraw, ImageFont

worker_file = Path(__file__).resolve().parents[1] / "frontend/src-tauri/src/style_redraw.py"
worker = runpy.run_path(str(worker_file))["run"]
events = []
calls = []


async def ready(*_args):
    return None


async def render(_session, crop, _draft, translation, steps, _label, profile, timings, _device, _cancel_path):
    calls.append((profile["kind"], translation, steps, profile["seed"]))
    timings.append(steps * 10)
    return Image.new("RGBA", crop.size, {"turbo": "red", "2511": "green"}[profile["kind"]])


def emit(kind, value):
    json.dumps(value)
    events.append((kind, value))


def draft(crop, *_args):
    return crop.copy(), crop.copy()


def auto_layout(source, regions, profile):
    payload = {"mode": "auto-layout", "steps": 1, "profile": profile, "regions": regions,
               "image": base64.b64encode(worker.__globals__["png"](source)).decode("ascii")}
    with patch.dict(worker.__globals__, {"emit": emit}):
        asyncio.run(worker(payload))
    return events[-1][1]


def test_cancel_only_owned_job():
    request_log = []
    async def request(_session, method, route, **_kwargs):
        request_log.append((method, route))
        return {"cancelled": True}

    async def exercise():
        globals = worker.__globals__
        check = globals["check_mosaic_cancel"]
        upload_calls = []
        async def upload(_session, _image):
            upload_calls.append("draft")
            return "draft.png"
        with patch.dict(globals, {"request": request, "mosaic_cancelled": lambda marker: bool(marker),
                                 "upload_image": upload}):
            await check(None, None, "other-client")
            try:
                await check(None, "cancel", "owned-prompt")
            except RuntimeError as error:
                assert "已取消" in str(error)
            else:
                raise AssertionError("a cancelled render must exit")
            try:
                await globals["render"](None, None, None, "", 1, "", {}, [], cancel_path="cancel")
            except RuntimeError as error:
                assert "已取消" in str(error)
            else:
                raise AssertionError("cancelled render reached image preparation")
        assert request_log == [("POST", "/api/jobs/owned-prompt/cancel")]
        assert not upload_calls

    asyncio.run(exercise())


def test_auto_layout():
    peer = Image.new("RGBA", (300, 140))
    ImageDraw.Draw(peer).rectangle((12, 42, 96, 62), fill="#332241")
    original = peer.copy()
    for x in range(98, 170, 16):
        ImageDraw.Draw(original).rectangle((x, 48, x + 10, 58), fill="white")
    source = [{"box": [19, 44, 101, 61], "text": "ITEM - 使う", "translation": "使用道具"}]
    encoded = base64.b64encode(worker.__globals__["png"](peer)).decode("ascii")
    profile = {"assetName": "command_0.png", "referenceImages": [encoded, encoded]}
    requested = auto_layout(original, source, profile)
    assert requested == {"annotations": [{"index": 0, "source": "使う"}]}, requested
    result = auto_layout(original, source, {**profile, "annotationTranslations": {"0": "使用"}})
    output = Image.open(io.BytesIO(base64.b64decode(result["image"])))
    assert output.crop((0, 0, 97, 140)).tobytes() == original.crop((0, 0, 97, 140)).tobytes()
    assert result["methods"] == ["透明说明排字"] and output.tobytes() != original.tobytes()

    with_clipped_art = original.copy()
    ImageDraw.Draw(with_clipped_art).rectangle((194, 85, 258, 115), fill="#6b579e")
    clipped = {"box": [180, 80, 220, 119], "text": "装備", "translation": "装备"}
    trial = auto_layout(with_clipped_art, [source[0], clipped], {**profile, "annotationTranslations": {"0": "使用"}})
    assert trial["retainedTransparentIndices"] == [1]
    assert trial["renderedBoxes"][0] and trial["renderedBoxes"][1] is None
    trial_image = Image.open(io.BytesIO(base64.b64decode(trial["image"])))
    assert trial_image.crop((180, 80, 270, 125)).tobytes() == with_clipped_art.crop((180, 80, 270, 125)).tobytes()
    assert auto_layout(with_clipped_art, [clipped], profile) == {"retainedTransparentIndices": [0]}
    unchanged = {**source[0], "translation": source[0]["text"]}
    unchanged_output = auto_layout(with_clipped_art, [unchanged, clipped], profile)
    assert unchanged_output["retainedTransparentIndices"] == [1]
    assert unchanged_output["renderedBoxes"] == [unchanged["box"], None] and "image" not in unchanged_output
    assert not auto_layout(with_clipped_art, [{**clipped, "manualWorkflow": True}], profile)

    backed = Image.new("RGBA", (150, 48))
    ImageDraw.Draw(backed).rectangle((3, 14, 146, 34), fill=(0, 0, 0, 176))
    ImageDraw.Draw(backed).rectangle((16, 20, 64, 26), fill=(255, 255, 255, 255))
    with patch.dict(worker.__globals__, {"paint_opaque_label": lambda *_: None, "recover_opaque_label": lambda *_: None}):
        on_panel = {**clipped, "box": [10, 16, 129, 33]}
        panel_profile = {"assetName": "panel.png"}
        assert auto_layout(backed, [on_panel], panel_profile) == {"retainedTransparentIndices": [0]}
        assert not auto_layout(backed, [{**on_panel, "manualWorkflow": True}], panel_profile)

    misplaced = [{"box": [100, 22, 170, 40], "text": "使う", "translation": "使用"}]
    recovered = auto_layout(original, misplaced, profile)
    assert recovered["methods"] == ["透明说明排字"]
    with Image.open(io.BytesIO(base64.b64decode(recovered["image"]))) as repaired:
        assert repaired.crop((0, 0, 97, 140)).tobytes() == original.crop((0, 0, 97, 140)).tobytes()
        assert repaired.crop((0, 0, 300, 42)).tobytes() == original.crop((0, 0, 300, 42)).tobytes()
    find_caption = worker.__globals__["family_annotation"]
    peers = [np.asarray(peer)] * 2
    assert find_caption(np.asarray(original), peers, [100, 3, 170, 20]) is None
    marked = original.copy()
    ImageDraw.Draw(marked).rectangle((100, 31, 104, 35), fill="#50e060")
    assert find_caption(np.asarray(marked), peers, misplaced[0]["box"]) is None

    double_peer = peer.copy()
    ImageDraw.Draw(double_peer).rectangle((12, 70, 96, 90), fill="#332241")
    double = original.copy()
    double.paste(original.crop((0, 42, 300, 63)), (0, 70))
    assert find_caption(np.asarray(double), [np.asarray(double_peer)] * 2, [100, 63, 170, 70]) is None

    panel = Image.new("RGBA", (150, 80), "#211624")
    pen = ImageDraw.Draw(panel)
    pen.rectangle((8, 16, 141, 48), outline="#b53ea2", width=2)
    for x in range(15, 49, 9):
        pen.rectangle((x, 21, x + 4, 35), fill="white")
    pen.rectangle((15, 53, 72, 57), fill="white")
    result = auto_layout(panel, [{"box": [12, 23, 75, 38], "text": "状態", "translation": "状态"}], {"assetName": "panel.png"})
    output = Image.open(io.BytesIO(base64.b64decode(result["image"])))
    expected = np.asarray(panel)
    frame = np.ptp(expected[:, :, :3], axis=2) > 67
    assert np.array_equal(np.asarray(output)[frame], expected[frame])
    assert output.crop((0, 50, 150, 80)).tobytes() == panel.crop((0, 50, 150, 80)).tobytes()
    assert result["methods"] == ["文字蒙版修补与排字"]

    small_font = str(Path("C:/Windows/Fonts/msyhbd.ttc"))
    compact = worker.__globals__["outlined_translation"]
    protected = np.zeros((13, 39), dtype=bool)
    protected[:, -1] = True
    label = compact("能力确认", (39, 13), 9, small_font, protected, compact=True)
    alpha = np.asarray(label.getchannel("A"))
    assert alpha.any() and not alpha[protected].any(), "compact text must fit without touching protected pixels"
    try:
        compact("能力确认", (8, 4), 9, small_font, compact=True)
    except worker.__globals__["GameLayoutFitError"] as error:
        assert "8 × 4" in str(error)
    else:
        raise AssertionError("unreadable text should fail rather than shrink without a lower limit")

    gradient = np.zeros((80, 150, 4), dtype=np.uint8)
    gradient[:, :, 3] = np.linspace(218, 35, 150).astype(np.uint8)
    banner = Image.fromarray(gradient.copy())
    pen = ImageDraw.Draw(banner)
    pen.rectangle((10, 23, 125, 43), fill="#000000")
    for x in range(15, 120, 11):
        pen.rectangle((x, 26, x + 4, 38), fill="white")
    pen.rectangle((113, 43, 116, 45), fill="#000000")
    pen.rectangle((15, 46, 95, 50), fill="white")
    result = auto_layout(banner, [{"box": [9, 27, 133, 45], "text": "街の入口", "translation": "入口"}], {"assetName": "banner.png"})
    output = np.asarray(Image.open(io.BytesIO(base64.b64decode(result["image"]))))
    assert np.array_equal(output[23:44, 88:126], gradient[23:44, 88:126]), "Black outline must also be removed from Alpha"
    assert np.array_equal(output[44:46, 113:117], gradient[44:46, 113:117]), "Remove detached antialias fragments from the old title"
    assert np.array_equal(output[46:], np.asarray(banner)[46:]), "Keep distinct subtitles unchanged"

    logo = Image.new("RGBA", (420, 180))
    pen = ImageDraw.Draw(logo)
    pen.rectangle((28, 24, 389, 102), fill="#513559")
    pen.rectangle((134, 80, 153, 156), fill="#513559")
    for x in (169, 200, 231, 262, 293, 324):
        pen.rectangle((x, 124, x + 18, 144), fill="#888888")
        pen.rectangle((x + 4, 127, x + 14, 141), fill="#eaeaea")
    caption = {"box": [142, 130, 350, 150], "text": "サブタイトル", "translation": "测试标题"}
    logo_profile = {"assetName": "sample_logo.png"}
    result = auto_layout(logo, [caption], logo_profile)
    output = np.asarray(Image.open(io.BytesIO(base64.b64decode(result["image"]))))
    expected = np.asarray(logo)
    left, top, right, bottom = result["renderedBoxes"][0]
    assert top < 130 and result["methods"] == ["透明 Logo 小字排版"]
    allowed = np.zeros(expected.shape[:2], dtype=bool)
    allowed[top:bottom, left:right] = True
    assert np.array_equal(output[~allowed], expected[~allowed]), "The export rectangle must cover all visible changes"
    assert np.array_equal(output[:, :160], expected[:, :160]), "The original wordmark crosses the OCR box"
    assert not output[124, 169, 3] and not output[124, 324, 3], "The clipped OCR box must not leave old glyphs"
    assert np.any(output[top:bottom, left:right, 3] > 128), "The complete replacement must contain visible glyphs"

    title = {"box": [15, 20, 375, 115], "text": "主題", "translation": "主标题"}
    partial = auto_layout(logo, [title, caption], logo_profile)
    assert partial["retainedLogoIndices"] == [0] and partial["renderedBoxes"] == [None, [left, top, right, bottom]]
    assert partial["image"] == result["image"], "The main wordmark stays intact when a detached caption can be rendered"
    overlapping = {**title, "box": [15, 20, 375, 132]}
    assert auto_layout(logo, [overlapping, caption], logo_profile) == {"retainedLogoIndices": [0, 1]}

    flat = Image.new("RGBA", (540, 340), "#090d10")
    flat.alpha_composite(logo, (30, 50))
    flat_caption = {**caption, "box": [142 + 30, 130 + 50, 350 + 30, 150 + 50]}
    rendered_flat = auto_layout(flat, [flat_caption], logo_profile)
    assert rendered_flat["methods"] == ["纯色底 Logo 小字排版"]
    flat_output = np.asarray(Image.open(io.BytesIO(base64.b64decode(rendered_flat["image"]))))
    flat_expected = np.asarray(flat)
    assert np.all(flat_output[:, :, 3] == 255)
    assert np.array_equal(flat_output[:, :190], flat_expected[:, :190]), "The main logo pixels must be preserved"
    assert not np.array_equal(flat_output, flat_expected)
    assert tuple(flat_output[124 + 50, 169 + 30]) == (9, 13, 16, 255), "Old strokes must be replaced with pure background"
    flat.putpixel((0, 60), (49, 13, 16, 255))
    matte = worker.__globals__["flat_logo_caption"]
    assert matte(flat, flat_caption, small_font) is None

    control = Image.new("RGBA", (180, 46), "#211624")
    pen = ImageDraw.Draw(control)
    pen.rounded_rectangle((6, 8, 173, 38), radius=3, outline="#bb39a2", width=2)
    font = ImageFont.truetype(r"C:\Windows\Fonts\msgothic.ttc", 16)
    pen.text((18, 13), "すべて", font=font, fill="#818181")
    result = auto_layout(control, [{"box": [13, 14, 83, 27], "text": "すべて", "translation": "全部"}], {"assetName": "sort.png"})
    output = np.asarray(Image.open(io.BytesIO(base64.b64decode(result["image"]))))
    expected = np.asarray(control)
    assert result["methods"] == ["原像素控件文字排版"]
    assert np.array_equal(output[np.ptp(expected[:, :, :3], axis=2) > 66], expected[np.ptp(expected[:, :, :3], axis=2) > 66])
    title_profile = {**profile, "assetName": "title_logo.png"}
    assert auto_layout(original, source, title_profile) == {"retainedLogoIndices": [0]}
    try:
        auto_layout(original, [{**source[0], "manualWorkflow": True}], title_profile)
    except ValueError as error:
        assert "复核" in str(error)
    else:
        raise AssertionError("a clipped manual region still needs a corrected selection")


def test_outlined_panel_repairs_only_selected_text():
    rows, cols = np.indices((110, 300))
    texture = 7 * np.sin(cols / 7) + 6 * np.cos(rows / 5 + cols / 15)
    base = np.clip(np.array([76, 45, 24]) + texture[:, :, None], 0, 255).astype(np.uint8)
    source = Image.fromarray(base).convert("RGBA")
    draw = ImageDraw.Draw(source)
    draw.multiline_text((37, 41), "扉は内側から\n閉ざされている", spacing=2,
                        font=ImageFont.truetype("C:/Windows/Fonts/YuGothM.ttc", 14),
                        fill=(252, 229, 164), stroke_width=1, stroke_fill=(20, 17, 28))
    draw.rectangle((146, 51, 154, 57), fill=(252, 229, 164))
    box = [31, 37, 139, 86]
    regions = [{"box": box, "text": "扉は内側から\n閉ざされている", "translation": "门从里面\n被锁住了"}]
    profile = {"assetName": "tooltip.png", "protectBoxes": [[144, 48, 156, 60]]}
    result = auto_layout(source, regions, profile)
    assert result["methods"] == ["文字蒙版补底与排字"], result.get("methods")
    output = np.asarray(Image.open(io.BytesIO(base64.b64decode(result["image"]))))
    delta = np.any(output != np.asarray(source), axis=2)
    x, y, right, bottom = box
    changed = int(delta[y:bottom, x:right].sum())
    assert changed and changed == int(delta.sum()), "only selected glyphs and their background may change"
    assert changed < (right - x) * (bottom - y) / 2, "the crop background must stay visible"

    clipped = source.copy()
    ImageDraw.Draw(clipped).rectangle((right - 2, y + 3, right - 1, bottom - 3), fill=(252, 229, 164))
    assert not auto_layout(clipped, regions, profile).get("image"), "a border crossing the crop must block local lettering"

    label = Image.fromarray(base).convert("RGBA")
    ImageDraw.Draw(label).text((40, 48), "古びた鍵", font=ImageFont.truetype("C:/Windows/Fonts/YuGothM.ttc", 16),
                              fill=(252, 229, 164), stroke_width=1, stroke_fill=(20, 17, 28))
    single = [{"box": [33, 46, 128, 72], "text": "古びた鍵", "translation": "旧钥匙"}]
    assert auto_layout(label, single, profile).get("image"), "the isolated label should be handled locally"
    ImageDraw.Draw(label).polygon([(120, 52), (124, 58), (120, 64), (116, 58)], fill=(252, 229, 164))
    assert not auto_layout(label, single, profile).get("image"), "a separate ornament inside the crop must survive"


def test_draft_lettering_uses_fill_instead_of_outline():
    program = worker.__globals__["program_layer"]
    font = ImageFont.truetype("C:/Windows/Fonts/YuGothM.ttc", 21)

    def fill_in_draft(background, fill, outline, detached=None):
        image = Image.new("RGBA", (147, 40), background)
        draw = ImageDraw.Draw(image)
        draw.text((9, 1), "ここから", font=font, fill=fill, stroke_width=2 if outline else 0, stroke_fill=outline)
        if detached:
            draw.rectangle((120, 10, 140, 30), fill=detached)
        protected = np.zeros((40, 147), dtype=bool)
        _, lettering = program(image, "从这里", "C:/Windows/Fonts/msyh.ttc", protected)
        draft_pixels = np.asarray(lettering)
        return np.median(draft_pixels[draft_pixels[:, :, 3] >= 180, :3], axis=0)

    pale = (240, 228, 240, 255)
    dark = (24, 30, 38, 255)
    assert fill_in_draft((50, 40, 55, 255), pale, dark).min() > 190
    assert fill_in_draft((170, 188, 192, 255), dark, pale).max() < 105
    assert fill_in_draft((43, 35, 59, 255), pale, None).min() > 190
    assert fill_in_draft((0, 0, 0, 0), pale, dark).max() < 70
    assert fill_in_draft((80, 80, 80, 255), pale, None, detached=(7, 5, 6, 255)).max() < 40


def test_mixed_local_and_model():
    source = Image.new("RGBA", (160, 65), "#211624")
    draw = ImageDraw.Draw(source)
    for x in range(15, 52, 9):
        draw.rectangle((x, 21, x + 4, 35), fill="white")
    local = {"box": [12, 23, 75, 38], "text": "状態", "translation": "状态"}
    model = {"box": [92, 18, 145, 41], "text": "配置", "translation": "设定", "manualWorkflow": True}
    result = auto_layout(source, [local, model], {"assetName": "panel.png"})
    local_image = Image.open(io.BytesIO(base64.b64decode(result["image"]))).convert("RGBA")
    assert result["renderedBoxes"][0] and result["renderedBoxes"][1] is None
    original = np.asarray(source)
    local_pixels = np.asarray(local_image)
    changed = np.any(local_pixels != original, axis=2)
    assert changed.any() and not changed[18:41, 92:145].any()

    calls.clear()
    payload = {"mode": "model", "steps": 8, "directory": "", "image": base64.b64encode(worker.__globals__["png"](source)).decode("ascii"),
               "regions": [{**model, "workflow": "turbo"}], "profile": {"kind": "auto", "seed": 42, "localImage": result["image"],
               "workflows": {"turbo": {"kind": "turbo", "steps": 8}}}}
    with patch.dict(worker.__globals__, {"ready": ready, "render": render, "emit": emit, "program_layer": draft}):
        asyncio.run(worker(payload))
    assert calls == [("turbo", "设定", 8, 42)]
    output = events[-1][1]
    assert output["renderedBoxes"] == [model["box"]]
    final = np.asarray(Image.open(io.BytesIO(base64.b64decode(output["image"]))).convert("RGBA"))
    assert np.array_equal(final[changed], local_pixels[changed])
    changed[18:41, 92:145] = True
    assert np.array_equal(final[~changed], original[~changed])

    calls.clear()
    payload["profile"]["protectBoxes"] = [[88, 26, 96, 36]]
    with patch.dict(worker.__globals__, {"ready": ready, "render": render, "emit": emit, "program_layer": draft}):
        try:
            asyncio.run(worker(payload))
        except ValueError as error:
            assert "保留原字范围重叠" in str(error)
        else:
            raise AssertionError("sampling may not overlap a retained label")
    assert not calls


def test_grouped_panel_uses_one_masked_repair():
    import cv2

    source = Image.new("RGBA", (176, 68), "#211624")
    draw = ImageDraw.Draw(source)
    boxes = [[8, 10, 76, 25], [90, 10, 158, 25], [8, 40, 76, 55], [90, 40, 158, 55]]
    for left, top, right, bottom in boxes:
        for x in range(left + 9, left + 40, 9):
            draw.rectangle((x, top + 2, x + 4, top + 12), fill="white")
    draw.line((7, 8, 7, 58), fill="#971185")
    draw.line((80, 8, 80, 58), fill="#971185")
    protected = [[3, 7, 9, 59], [79, 7, 83, 59]]
    data = np.asarray(source).copy()
    output = data.copy()
    drafts = [dict(box=box, text="開始", translation="开始", **({"manualWorkflow": True} if i == 3 else {}))
              for i, box in enumerate(boxes)]
    rendered = [None] * len(drafts)
    fonts = Path("C:/Windows/Fonts")
    repair = worker.__globals__["grouped_panel_layout"]
    with patch.object(cv2, "inpaint", wraps=cv2.inpaint) as work:
        assert repair(data, output, drafts, boxes, rendered, protected, str(fonts / "msyh.ttc")) == 3
        assert work.call_count == 1
    assert rendered[3] is None
    x, y, right, bottom = boxes[3]
    assert np.array_equal(output[y:bottom, x:right], data[y:bottom, x:right])
    mask = np.zeros(data.shape[:2],dtype=bool)
    for x, y, right, bottom in filter(None, rendered):
        mask[y:bottom, x:right] = True
    assert np.array_equal(output[~mask], data[~mask])
    assert np.array_equal(output[:, :, 3], data[:, :, 3])
    for left, top, right, bottom in protected:
        assert np.array_equal(output[top:bottom, left:right], data[top:bottom, left:right])


def test_resume_cached_text_regions():
    with TemporaryDirectory(dir=worker_file.parents[3] / "tmp", prefix="text-redraw-cache-test-") as scratch:
        root = Path(scratch)
        model = root / "ComfyUI/models/diffusion_models" / "fixture.safetensors"
        clip = root / "ComfyUI/models/text_encoders" / "fixture.safetensors"
        vae = root / "ComfyUI/models/vae" / "fixture.safetensors"
        for weight in (model, clip, vae):
            weight.parent.mkdir(parents=True)
            weight.write_bytes(b"fake checkpoint weights")
        source = Image.new("RGBA", (30, 12), "white")
        payload = {"mode": "model", "steps": 8, "directory": scratch,
                   "image": base64.b64encode(worker.__globals__["png"](source)).decode("ascii"),
                   "regions": [{"box": [1, 1, 12, 10], "translation": "开始", "workflow": "turbo"},
                               {"box": [17, 1, 28, 10], "translation": "保存", "workflow": "turbo"}],
                   "profile": {"kind": "auto", "seed": 42, "workflows": {"turbo":
                       {"kind": "turbo", "steps": 8, "model": model.name, "clip": clip.name, "vae": vae.name}}}}
        invocations = []
        should_fail = True
        async def render_region(_session, crop, _draft, text, *_args):
            invocations.append(text)
            if should_fail and text == "保存":
                raise RuntimeError("测试取消")
            return Image.new("RGBA", crop.size, "red")

        starts = []
        async def start_worker(*_args):
            starts.append(True)

        with patch.dict(worker.__globals__, {"ready": start_worker, "render": render_region, "emit": emit, "program_layer": draft}):
            try:
                asyncio.run(worker(payload))
            except RuntimeError as error:
                assert "测试取消" in str(error)
            else:
                raise AssertionError("the second crop must simulate interrupted processing")
            assert invocations == ["开始", "保存"]
            should_fail = False
            asyncio.run(worker(payload))
            assert invocations == ["开始", "保存", "保存"], "restart should run only the missing region"
            asyncio.run(worker(payload))
            assert len(starts) == 2, "fully cached restart should not start ComfyUI"
            payload["regions"][1]["translation"] = "存档"
            payload["profile"]["seed"] = 1234
            asyncio.run(worker(payload))
            assert invocations == ["开始", "保存", "保存", "存档"], "editing one caption must keep the other crop"
            payload["regions"].reverse()
            payload["profile"]["seed"] = 5678
            asyncio.run(worker(payload))
            assert len(starts) == 3, "reordering captions should reuse both cached crops"
            model.write_bytes(b"updated model asset")
            asyncio.run(worker(payload))
            assert invocations[-2:] == ["存档", "开始"], "new weights invalidate cached crops"
            region = payload["regions"][0]
            crop = source.crop(region["box"])
            workflow = payload["profile"]["workflows"]["turbo"]
            current, previous = worker.__globals__["text_redraw_cache_paths"](
                scratch, {**workflow, "seed": 5678}, 8, region["translation"], crop, crop,
                np.zeros((crop.height, crop.width), dtype=bool), False,
            )
            current.rename(previous)
            asyncio.run(worker(payload))
            assert len(starts) == 4, "an in-progress redraw still reads the previous cache format"


def test_category_graphs():
    build = worker.__globals__["workflow"]
    common = {"model": "model", "clip": "clip", "vae": "vae", "seed": 142}
    ui = build("draft", "original", "保存", 8, None, {**common, "category": "ui", "kind": "turbo",
              "resolution": 640, "cfg": 1})
    assert ui["5"]["inputs"]["resolution"] == 640 and ui["7"]["inputs"]["cfg"] == 1
    assert len(ui["10"]["inputs"]["sigmas"].split(",")) == 9
    for category, resolution, steps, cfg, denoise, guidance in (
        ("texture", 768, 16, 3.2, .62, "panel borders"),
        ("lettering", 1024, 24, 4, .82, "ink texture"),
    ):
        graph = build("draft", "original", "保存", steps, None, {**common, "kind": "2511", "category": category,
                      "resolution": resolution, "cfg": cfg, "denoise": denoise})
        assert graph["5"]["class_type"] == "ImageScaleToTotalPixels"
        assert graph["5"]["inputs"]["megapixels"] == (resolution / 1024) ** 2
        assert graph["12"]["inputs"]["pixels"] == ["5", 0] and guidance in graph["6"]["inputs"]["prompt"]
        assert [graph["13"]["inputs"][k] for k in ("steps", "cfg", "denoise")] == [steps, cfg, denoise]
    manual = build("draft", "original", "保存", 20, None, {**common, "kind": "2511"})
    assert manual["5"]["class_type"] == "FluxKontextImageScale" and manual["13"]["inputs"]["denoise"] == 1

    source = Image.new("RGBA", (80, 44), "#ada699")
    result = Image.new("RGBA", source.size, "#8d7584")
    ImageDraw.Draw(source).rectangle((7, 9, 20, 25), fill="#342730")
    ImageDraw.Draw(result).rectangle((30, 12, 40, 29), fill="#36222e")
    final = np.asarray(worker.__globals__["preserve_smooth_lettering_background"](source, result))
    assert np.array_equal(final[9:26, 7:21], np.tile([173, 166, 153, 255], (17, 14, 1)))
    assert not np.array_equal(final[12:30, 30:41], np.asarray(source)[12:30, 30:41])
    assert np.array_equal(final[:, 41:], np.asarray(source)[:, 41:])


def test_native_text_redraw_reuses_identical_references(height, category, reference_area, reuse_steps=False):
    native = worker.__globals__
    crop = Image.new("RGBA", (47, height), "white")
    profile = {"kind": "2511", "model": "model", "clip": "clip", "vae": "vae", "seed": 142,
               "category": category, "resolution": 768, "cfg": 3.2, "denoise": .62, "reuseSamplerSteps": reuse_steps}
    names = iter(("draft", "original"))
    captured = {}

    async def upload(_session, _image):
        return next(names)

    async def submit(_session, graph, *_args, **_kwargs):
        captured.update(graph)
        return native["png"](crop), {}

    with patch.dict(native, {"upload_image": upload, "run_image_graph": submit, "emit": emit}):
        asyncio.run(native["render"](None, crop, crop, "保存", 16, "区域 1 / 1", profile, []))

    assert "vae" not in captured["6"]["inputs"] and "vae" not in captured["7"]["inputs"]
    assert captured["6"]["inputs"]["image1"] == captured["7"]["inputs"]["image1"] == ["5", 0]
    assert captured["6"]["inputs"]["image2"] == captured["7"]["inputs"]["image2"] == ["16", 0]

    def ordered_references(node_id):
        inputs = captured[node_id]["inputs"]
        refs = []
        key = inputs["conditioning"][0]
        while captured[key]["class_type"] == "ReferenceLatent":
            ref = captured[key]["inputs"]
            refs.insert(0, ref["latent"][0])
            key = ref["conditioning"][0]
        return refs

    refs = ordered_references("8")
    assert refs == ordered_references("9") and len(refs) == 2
    for ref, source_node in zip(refs, ("5", "16")):
        encode = captured[ref]
        assert encode["class_type"] == "VAEEncode" and encode["inputs"]["vae"] == ["3", 0]
        resize = captured[encode["inputs"]["pixels"][0]]
        assert resize["inputs"] == {"image": [source_node, 0], "upscale_method": "area",
                                    "megapixels": reference_area, "resolution_steps": 8}
    assert captured["5"]["inputs"]["megapixels"] == (768 / 1024) ** 2
    assert captured["13"]["inputs"]["latent_image"] == ["12", 0]
    assert captured["13"]["inputs"]["steps"] == 16
    if reuse_steps:
        assert captured["13"]["inputs"]["model"] == ["70", 0]
        assert captured["70"] == {"class_type": "EasyCache", "inputs": {
            "model": ["11", 0], "reuse_threshold": .20, "start_percent": .15, "end_percent": .95, "verbose": False,
        }}
    else:
        assert captured["13"]["inputs"]["model"] == ["11", 0]


def test_auto_step_reuse_requires_supported_node_and_compact_reference():
    native = worker.__globals__
    source = Image.new("RGBA", (57, 65), "white")
    work = {"kind": "2511", "category": "texture", "steps": 16, "model": "model", "clip": "clip", "vae": "vae"}
    payload = {
        "image": base64.b64encode(native["png"](source)).decode("ascii"), "mode": "model", "directory": "", "steps": 16,
        "profile": {"kind": "auto", "seed": 42, "workflows": {"texture": work}},
        "regions": [{"box": [0, start, 55, end], "translation": "名称", "workflow": "texture"}
                    for start,end in ((0,23),(25,36),(40,64))],
    }
    options = []

    async def render_capture(_session, crop, _draft, _text, _steps, _label, profile, *_rest):
        options.append(bool(profile.get("reuseSamplerSteps")))
        return crop

    for supported in (True,False):
        options.clear()
        probe = AsyncMock(return_value=supported)
        with patch.dict(native, {"ready": ready, "render":render_capture, "emit":emit, "program_layer":draft,
                                 "supports_easy_cache":probe}):
            asyncio.run(worker(payload))
        assert options == [supported,False,supported]
        probe.assert_awaited_once()

    with TemporaryDirectory() as root:
        for folder, filename in (("diffusion_models","model"),("text_encoders","clip"),("vae","vae")):
            target = Path(root) / "ComfyUI/models" / folder / filename
            target.parent.mkdir(parents=True)
            target.write_bytes(b"model")
        crop = source.crop((0,0,55,23))
        before = native["text_redraw_cache_paths"](root, {**work,"seed":42}, 16, "名称", crop, crop,
                                                  np.zeros((23,55),dtype=bool), False)
        later = native["text_redraw_cache_paths"](root, {**work,"seed":42}, 16, "名称", crop, crop,
                                                 np.zeros((23,55),dtype=bool), False, True)
        assert before == later[:1] and before[0] != later[1]


def test_graph_progress_reports_real_stages():
    native = worker.__globals__
    session = MagicMock()
    socket = session.ws_connect.return_value.__aenter__.return_value

    def packet(kind, **data):
        return SimpleNamespace(type=native["aiohttp"].WSMsgType.TEXT,
                               json=lambda: {"type": kind, "data": {"prompt_id": "redraw", **data}})

    socket.receive = AsyncMock(side_effect=[
        packet("execution_start"),
        packet("executing", node="1"),
        packet("executing", node="2"),
        packet("progress", node="2", value=1, max=3),
        packet("executing", node="3"),
        packet("progress", node="3", value=1, max=16),
        packet("executing", node="4"),
        packet("execution_success"),
    ])
    graph = {str(index): {"class_type": name} for index, name in enumerate(
        ("UnetLoaderGGUF", "TextEncodeQwenImageEditPlus", "KSampler", "VAEDecode", "PreviewImage"), 1)}
    with patch.dict(native, {"request": AsyncMock(return_value={"prompt_id": "redraw"}),
                             "read_graph_history": AsyncMock(return_value={"status": {"status_str": "success"}}),
                             "graph_history_image": AsyncMock(return_value=b"png"), "emit": emit}):
        start = len(events)
        result, _ = asyncio.run(native["run_image_graph"](session, graph, "5", "区域 1 / 1", [], report_stages=True))
    assert result == b"png"
    assert [message.split(" · ")[-1] for kind, message in events[start:] if kind == "status"] == [
        "已提交，等待 ComfyUI", "ComfyUI 已开始处理", "正在加载重绘模型",
        "正在编码参考图与重绘指令", "正在准备采样", "采样 1 / 16", "正在解码重绘结果",
    ]


def test_multiline_panel_recovers_gradient_under_old_letters():
    native = worker.__globals__
    x, y, right, bottom = box = [12, 8, 112, 28]
    source = np.empty((37, 128, 4), dtype=np.uint8)
    source[:] = [35, 29, 40, 255]
    source[:, :, 0] += np.arange(128, dtype=np.uint8) // 4
    source[:, :, 2] += np.arange(128, dtype=np.uint8) // 4
    image = source.copy()
    old_letters = np.zeros((20, 100), dtype=bool)
    for top in (2, 11):
        for col in range(42, 75, 5):
            old_letters[top:top + 6, col:col + 3] = True
    image[y:bottom, x:right][old_letters] = [205, 195, 213, 255]
    region = {"box": box, "text": "なまえ\nせつめい", "translation": "名称\n说明"}
    font = str(Path("C:/Windows/Fonts/msyh.ttc"))
    origin, patch = native["multiline_panel_patch"](image, region, [box], font)
    assert origin == (x, y)
    changed = np.asarray(patch)
    assert np.array_equal(changed[:, 35:], source[y:bottom, x+35:right]), "the erased side matches the clean gradient"
    assert not np.array_equal(changed[:, :35], source[y:bottom, x:x+35]), "the new text was drawn"
    overlap = [x + 44,y + 2,x + 46,y + 5]
    assert native["multiline_panel_patch"](image, region, [box, overlap], font) is None
    crossing = image.copy()
    crossing[y - 1, x + 48] = [205, 195, 213, 255]
    assert native["multiline_panel_patch"](crossing, region, [box], font) is None

    first = {"box": [x, y, right, y + 10], "text": "なまえ", "translation": "名称"}
    second = {"box": [x, y + 10, right, bottom], "text": "せつめい", "translation": "说明"}
    occupied = [r["box"] for r in (first, second)]
    local = image.copy()
    rendered = [None, None]
    pack = native["adjacent_panel_lines"]
    assert pack(image, local, [first, second], occupied, rendered, font)
    assert rendered[0][3] <= rendered[1][1]
    assert np.array_equal(local[y:bottom, x:right], changed)
    outside = np.ones(image.shape[:2], dtype=bool)
    outside[y:bottom, x:right] = False
    assert np.array_equal(local[outside], image[outside])

    for lower, neighbors in (({**second, "manualWorkflow": True}, occupied),
                              ({**second, "translation": "内容" * 60}, occupied),
                              (second, [*occupied, overlap])):
        local = image.copy()
        rendered = [None, None]
        assert not pack(image, local, [first, lower], neighbors, rendered, font)
        assert rendered == [None, None] and np.array_equal(local, image)


def test_connected_outline_requires_two_intact_rows():
    native = worker.__globals__
    clean = np.full((48, 112, 4), [40, 28, 45, 255], dtype=np.uint8)
    clean[:, :, 0] += np.arange(112, dtype=np.uint8) // 4
    source = clean.copy()
    for row in (12, 22):
        for x in range(22, 92, 9):
            source[row-1:row+9, x-1:x+6, :3] = (22, 14, 26)
            source[row:row+8, x:x+5, :3] = (211, 207, 221)
    pair = (
        {"box": [20, 11, 99, 21], "text": "名前を表示", "translation": "名称"},
        {"box": [20, 21, 95, 31], "text": "説明を表示", "translation": "说明"},
    )
    font = str(Path("C:/Windows/Fonts/msyh.ttc"))
    draw = native["connected_panel_outline"]
    (left, top), patch, split, check = draw(source, *pair, [], font)
    assert check["p95"] <= 1 and check["backgroundErased"] == check["remainingOutline"] == 0
    final = source.copy()
    final[top:top+patch.height, left:left+patch.width] = np.asarray(patch)
    assert np.array_equal(final[11:31, 65:99], clean[11:31, 65:99])
    changed = np.any(final != source, axis=2)
    assert changed[10:top+split, 20:50].any() and changed[top+split:33, 20:50].any()
    changed[10:33, 20:99] = False
    assert not changed.any()
    protected = [[20, 17, 24, 25]]
    assert draw(source, *pair, protected, font) is None
    attached_icon = source.copy()
    attached_icon[16:19, 18:23, :3] = (22, 14, 26)
    assert draw(attached_icon, *pair, [], font) is None
    assert draw(source, pair[0], {**pair[1], "translation": "说明" * 80}, [], font) is None


def test_dense_panel_keeps_already_translated_stats():
    source = Image.new("RGBA", (150, 90), (36, 26, 42, 255))
    regions = [{"box": [5, y, 120, y+7], "text": "速度 5 / 平均 1", "translation": "速度：5 / 平均：1"}
               for y in range(4, 84, 10)]
    result = auto_layout(source, regions, {"assetName": "window-panel.png"})
    assert result.get("unchanged") is True and "retainedOutlineIndices" not in result
    same = worker.__globals__["same_panel_stat_text"]
    assert same("回避 +13% / 攻击 -2", "回避: +13% / 攻击：-2")
    assert same("速度 5 / 平均 1", "速度：5 / 平均速度：1")
    assert not same("速度 5 / 平均 1", "速度：5 / 平均攻击：1")
    assert not same("速度 5 / 平均 1", "速度：5 / 平均速度：2")
    for alternative in ("回避 13% / 攻击 -2", "回避 +13 / 攻击 -2", "回避 +13% / 攻击 2",
                        "回避 +13% / 防御 -2", "回避 :+13% / 攻击 -3"):
        assert not same("回避 +13% / 攻击 -2", alternative)
    assert not same("时间 12:34 / 上限 5", "时间 1234 / 上限 5")


def test_native_outline_uses_only_an_aligned_label_pair():
    workers = worker.__globals__
    native = Image.new("RGBA", (120, 56), (54, 29, 57, 255))
    art = ImageDraw.Draw(native)
    art.rectangle((74, 19, 85, 27), fill=(221, 221, 222, 255))
    clean = native.copy()
    for x in (31, 40, 49):
        art.rectangle((x - 1, 18, x + 5, 28), fill=(26, 14, 28, 255))
        art.rectangle((x, 19, x + 4, 27), fill=(130, 174, 235, 255))
    region = {"text": "売却額 540", "translation": "售价 540", "box": [29, 18, 89, 28]}
    encode = lambda image: base64.b64encode(workers["png"](image)).decode("ascii")
    reference = {"label": "売却額", "visible": encode(native), "withoutLabel": encode(clean)}
    profile = {"nativeOutlineReference": reference, "assetName": "panel.png"}
    result = auto_layout(native, [region], profile)
    repair, = result["outlineRepairs"]
    assert repair["method"] == "native_label_reference" and repair["p95"] <= 1
    assert repair["backgroundErased"] == repair["remainingOutline"] == 0
    output = np.asarray(Image.open(io.BytesIO(base64.b64decode(result["image"]))))
    diff = np.any(output != np.asarray(native), axis=2)
    assert diff.any() and not diff[:, 55:].any()
    assert not diff[:, :30].any() and not diff[:18].any() and not diff[29:].any()

    method = workers["native_outline_label_patch"]
    pair = workers["native_outline_pair"](native, profile)
    font = str(Path("C:/Windows/Fonts/msyh.ttc"))
    assert method(np.asarray(native), {**region, "translation": "售价 541"}, pair, font) is None
    shifted = np.asarray(native).copy()
    shifted[17, 32] = [63, 29, 57, 255]
    assert method(shifted, region, pair, font) is None
    mixed = clean.copy()
    ImageDraw.Draw(mixed).rectangle((74, 19, 85, 27), fill=(54, 29, 57, 255))
    changed_pair = {**reference, "withoutLabel": encode(mixed)}
    rejected = auto_layout(native, [region], {**profile, "nativeOutlineReference": changed_pair})
    assert not any(proof.get("method") == "native_label_reference" for proof in rejected.get("outlineRepairs", []))


def test_stat_outline_only_replaces_the_changed_label():
    clean = np.full((76, 138, 4), [55, 29, 57, 255], dtype=np.uint8)
    source = clean.copy()
    for x in (20, 28, 36, 76, 84, 92):
        source[26:36, x-1:x+7, :3] = (34, 17, 35)
        source[27:35, x:x+5, :3] = (91, 132, 214)
    source[28:35, 51:57, :3] = (188, 187, 190)
    source[28:35, 63:66, :3] = (115, 109, 114)
    source[28:35, 107:112, :3] = (221, 221, 221)
    region = {"box": [17, 26, 115, 36], "text": "攻撃力 11 / 防御力 5", "translation": "攻击力 11 / 防御力 5"}
    method = worker.__globals__["panel_stat_outline"]
    font = str(Path("C:/Windows/Fonts/msyh.ttc"))
    (x, y), patch, proof = method(source, region, [], font)
    actual = source.copy()
    actual[y:y+patch.height, x:x+patch.width] = np.asarray(patch)
    assert proof["p95"] <= 1 and proof["backgroundErased"] == proof["remainingOutline"] == 0
    assert x+patch.width < 51 and np.array_equal(source[:, 51:], actual[:, 51:])
    assert not np.array_equal(source[:, :45], actual[:, :45])
    assert method(source, {**region, "translation": "攻击力 1 / 防御力 5"}, [], font) is None
    assert method(source, region, [[24, 29, 29, 34]], font) is None
    touching = source.copy()
    touching[29, 42:52, :3] = (34, 17, 35)
    assert method(touching, region, [], font) is None

    single = {**region, "box": [17, 26, 59, 36], "text": "攻撃力 11", "translation": "攻击力 11"}
    present = Image.fromarray(source)
    prior = present.copy()
    ImageDraw.Draw(prior).rectangle((106, 41, 113, 46), fill="red")
    retry = auto_layout(present, [single], {"outlineRetry": True, "protectBoxes": [[50, 27, 59, 36]],
        "priorLocalImage": base64.b64encode(worker.__globals__["png"](prior)).decode("ascii")})
    assert retry["outlineRepairs"] == [{"index": 0, **proof}]
    result = np.asarray(Image.open(io.BytesIO(base64.b64decode(retry["image"]))))
    assert np.array_equal(np.asarray(prior)[:, 50:], result[:, 50:])
    assert not np.array_equal(source[26:36, 17:45], result[26:36, 17:45])
    assert method(source, {**single, "translation": "攻击力 12"}, [], font) is None
    assert method(touching, single, [[50, 27, 59, 36]], font) is None


def test_outline_short_caption_keeps_existing_patches():
    src = Image.new("RGBA", (110, 65), (54, 29, 55, 255))
    draw = ImageDraw.Draw(src)
    for x in range(25, 66, 8):
        draw.rectangle((x-1, 23, x+5, 32), fill=(30, 17, 32, 255))
        draw.rectangle((x, 24, x+4, 31), fill=(208, 205, 213, 255))
    region = {"box": [22, 22, 72, 35], "text": "見た目は盾", "translation": "从它的外观来看像一面盾牌"}
    native = worker.__globals__
    font = str(Path("C:/Windows/Fonts/msyh.ttc"))
    limit = native["compact_outline_caption"](np.asarray(src), region, [], font)
    assert isinstance(limit, int) and 4 <= limit <= 6
    previous = src.copy()
    previous.putpixel((16, 27), (211, 82, 43, 255))
    profile = {"outlineRetry": "compact",
               "priorLocalImage": base64.b64encode(native["png"](previous)).decode("ascii")}
    short = {**region, "translation": "外观如盾"}
    result = native["retry_outline_layout"](src, [short], profile, font)
    assert result["outlineRepairs"] == [{"index": 0, "p95": 0, "backgroundErased": 0, "remainingOutline": 0}]
    final = Image.open(io.BytesIO(base64.b64decode(result["image"])))
    assert final.getpixel((16, 27)) == previous.getpixel((16, 27))
    assert result["renderedBoxes"][0][0] >= 22
    assert not native["retry_outline_layout"](src, [short], {**profile, "protectBoxes": [[25, 24, 30, 29]]}, font)


def test_flanked_outline_finds_the_full_colored_caption():
    source = np.full((96, 105, 4), [55, 29, 56, 255], dtype=np.uint8)
    source[:, :, 0] += np.arange(source.shape[1], dtype=np.uint8) // 8
    # The outline reaches beyond the OCR right edge. The nearby icon never
    # participates in the background samples or the paint.
    for x in (33, 41, 49, 57):
        source[39:51, x-1:x+5, :3] = (37, 20, 37)
        source[40:50, x:x+4, :3] = (78, 169, 79)
    source[36:52, 23:29, :3] = (68, 92, 129)
    region = {"box": [30, 38, 60, 50], "text": "短い剣", "translation": "短剑"}
    font = str(Path("C:/Windows/Fonts/msyh.ttc"))
    method = worker.__globals__["flanked_panel_outline"]
    (x, y), patch, proof = method(source, region, [[23, 36, 29, 52]], font)
    assert proof == {"p95": 0, "backgroundErased": 0, "remainingOutline": 0}
    assert x >= 30 and x+patch.width == 62
    output = source.copy()
    output[y:y+patch.height, x:x+patch.width] = np.asarray(patch)
    assert np.array_equal(output[:, :30], source[:, :30])
    assert np.array_equal(output[:, 62:], source[:, 62:])
    crossing = source.copy()
    crossing[44, 61:65, :3] = (37, 20, 37)
    assert method(crossing, region, [], font) is None

    numbers = np.full((96, 105, 4), [55, 29, 56, 255], dtype=np.uint8)
    for l, r, color in ((26, 38, (90, 135, 205)), (40, 44, (211, 210, 208)),
                        (46, 49, (95, 92, 97)), (51, 64, (90, 135, 205)),
                        (65, 71, (214, 214, 215))):
        numbers[39:48, l-1:r+1, :3] = (36, 17, 36)
        numbers[40:47, l:r, :3] = color
    stats = {"box": [24, 39, 74, 48], "text": "属性 5 / 重さ 3", "translation": "属性：5 / 重量：3"}
    assert method(numbers, stats, [], font) is not None
    assert method(numbers, {**stats, "translation": "属性：5 / 重量：8"}, [], font) is None


def test_bottom_panel_preserves_the_image_edge():
    source = np.full((90, 150, 4), [43, 31, 41, 255], dtype=np.uint8)
    source[:, :, :3] -= np.arange(90, dtype=np.uint8)[:, None, None] // 4
    source[:, :, 0] += (np.maximum(0, 96-np.arange(150)) // 5).astype(np.uint8)
    source[-1, :, :3] = 0
    for x in range(34, 94, 8):
        source[75:87, x-1:x+6, :3] = (23, 10, 22)
        source[76:86, x:x+5, :3] = (126, 124, 128)
    source[73:88, 21:29, :3] = (99, 74, 62)
    region = {"box": [30, 77, 101, 90], "text": "軽いバックラー", "translation": "轻型小圆盾"}
    font = str(Path("C:/Windows/Fonts/msyh.ttc"))
    method = worker.__globals__["gradient_panel_outline"]
    (x, y), patch, check = method(source, region, [[21, 73, 29, 88]], font)
    assert check == {"p95": 0, "backgroundErased": 0, "remainingOutline": 0}
    output = source.copy()
    output[y:y+patch.height, x:x+patch.width] = np.asarray(patch)
    assert np.array_equal(output[:, :30], source[:, :30])
    assert np.array_equal(output[-3:], source[-3:])
    assert method(source, region, [[107, 75, 112, 80]], font) is None
    clipped = source.copy()
    clipped[86:89, 34:38, :3] = (126, 124, 128)
    assert method(clipped, region, [], font) is None

    button = source.copy()
    button[:] = (59, 48, 61, 255)
    button[:, :, :3] -= np.arange(90, dtype=np.uint8)[:, None, None] // 4
    button[:, :, 0] += (np.maximum(0, 61-np.arange(150)) // 5).astype(np.uint8)
    for x in (37, 44, 51):
        button[39:48, x-1:x+6, :3] = (27, 22, 29)
        button[40:47, x:x+5, :3] = (116, 113, 118)
    label = {"box": [33, 39, 60, 48], "text": "捨てる", "translation": "丢弃"}
    assert method(button, label, [], font) is not None
    assert method(button, label, [[64, 41, 68, 43]], font) is None


def test_recovers_only_stable_opaque_ink():
    native = worker.__globals__
    original = np.empty((76, 112, 4), dtype=np.uint8)
    original[:] = [42, 32, 45, 255]
    original[30:41, 34:62, :3] = 190
    attempted = []

    def background(source, box):
        x, y, right, bottom = box
        attempted.append(y)
        patch = source[y:bottom, x:right].copy()
        visible = patch[:, :, 0] == 190
        patch[visible, :3] = (42, 32, 45)
        return (x, y), patch, (0, 0, right - x, bottom - y), np.zeros(visible.shape, dtype=bool), 11, False

    def paint(repaired, *_):
        origin, picture, *_ = repaired
        return origin, Image.fromarray(picture), "文字蒙版补底与排字"

    with patch.dict(native, {"opaque_label": background, "paint_opaque_label": paint}):
        result = native["recover_opaque_label"](original, [39, 39, 69, 53], "状态", "")
        assert result is not None
        assert attempted == [37, 35, 33, 31, 29, 27], "partial ink can fit before the full footprint stabilizes"
        (x, y), picture, _ = result
        restored = original.copy()
        restored[y:y + picture.height, x:x + picture.width] = np.asarray(picture)
        assert np.all(restored[:, :, :3] == (42, 32, 45))
        assert native["recover_opaque_label"](original, [69, 39, 98, 53], "状态", "") is None

    clipped = np.empty((64, 96, 4), dtype=np.uint8)
    clipped[:] = [42, 32, 45, 255]
    for left in (40, 51, 62):
        clipped[20:34, left:left + 5, :3] = 210
    assert native["opaque_label"](clipped, [35, 18, 91, 36]) is not None
    assert native["opaque_label"](clipped, [35, 24, 91, 36]) is not None, "a clean preceding row leaves the band intact"
    assert native["opaque_label"](clipped, [35, 25, 91, 37]) is None, "a visible partial band must not count as a local success"


def test_single_outline_requires_intact_border_and_background():
    original = Image.new("RGBA", (146, 53), (36, 25, 38, 255))
    draw = ImageDraw.Draw(original)
    rim = (103, 30, 105, 255)
    for x in (34, 42, 60, 69):
        draw.rectangle((x - 1, 18, x + 4, 32), fill=rim)
        draw.rectangle((x, 19, x + 3, 31), fill="white")
    region = {"box": [29, 16, 83, 35], "text": "短い剣", "translation": "短剑"}
    profile = {"assetName": "status_bar.png"}
    result = auto_layout(original, [region], profile)
    assert result["outlineRepairs"] == [{"index": 0, "p95": 0, "backgroundErased": 0, "remainingOutline": 0}], result.keys()
    rendered = Image.open(io.BytesIO(base64.b64decode(result["image"])))
    before, after = np.asarray(original), np.asarray(rendered)
    assert not np.array_equal(before, after)
    outside = np.any(before != after, axis=2)
    outside[16:35, 29:83] = False
    assert not outside.any()
    connected = original.copy()
    connected_draw = ImageDraw.Draw(connected)
    connected_draw.line((29, 29, 35, 29), fill=rim, width=1)
    rejection = auto_layout(connected, [region], profile)
    assert rejection["retainedOutlineIndices"] == [0] and "image" not in rejection
    proof, = rejection["outlineRejections"]
    assert proof["index"] == 0 and proof["reason"] == "outline_not_isolated", proof
    assert proof["p95"] == 0 and proof["eraseRatio"] > 0 and proof["misErasedPixels"] == 0, proof
    assert proof["unclassifiedContinuationPixels"] > 0, proof
    prior = original.copy()
    ImageDraw.Draw(prior).rectangle((100, 20, 110, 26), fill="red")
    retry = auto_layout(original, [region], {**profile, "outlineRetry": True,
        "priorLocalImage": base64.b64encode(worker.__globals__["png"](prior)).decode("ascii")})
    assert retry["outlineRepairs"] == result["outlineRepairs"]
    recovered = Image.open(io.BytesIO(base64.b64decode(retry["image"])))
    assert recovered.crop((99, 19, 112, 28)).tobytes() == prior.crop((99, 19, 112, 28)).tobytes()

    matches = worker.__globals__["verified_outline_reference"]
    blank = np.asarray(Image.new("RGBA", (60, 26), (36, 25, 38, 255))).copy()
    annotated = blank.astype(np.int16).copy()
    annotated[8:18, 12:42, :3] = 230
    clean = np.s_[5:22, 7:49]
    allowed = np.zeros(blank.shape[:2], dtype=bool)
    fit = matches(annotated, allowed, blank, clean)
    assert fit is not None and fit[0] == 0
    wrong_border = blank.copy()
    wrong_border[:2, :, :3] = (72, 33, 78)
    assert matches(annotated, allowed, wrong_border, clean) is None
    other_caption = blank.copy()
    other_caption[7:16, 10:17, :3] = 220
    assert matches(annotated, allowed, other_caption, clean) is None
    damaged_holdout = original.copy()
    bad_draw = ImageDraw.Draw(damaged_holdout)
    bad_draw.line((28, 14, 85, 14), fill="#a02099", width=1)
    bad_draw.line((28, 36, 85, 36), fill="#a02099", width=1)
    rejection = auto_layout(damaged_holdout, [region], profile)
    assert rejection["retainedOutlineIndices"] == [0] and "image" not in rejection
    proof, = rejection["outlineRejections"]
    assert proof["reason"] == "background_p95_exceeded" and proof["p95"] > 1, proof
    assert proof["eraseRatio"] is None and proof["misErasedPixels"] is None, proof


def test_bright_control_removes_clipped_strokes_and_protects_outline():
    original = Image.new("RGBA", (220, 60))
    painter = ImageDraw.Draw(original)
    painter.rounded_rectangle((6, 17, 212, 55), radius=9, fill="black", outline="#cc00a8", width=3)
    painter.rounded_rectangle((66, 4, 155, 47), radius=10, fill="black", outline="#cc00a8", width=3)
    font_path = r"C:\Windows\Fonts\msyhbd.ttc"
    painter.text((80, 8), "解読率", fill="white", font=ImageFont.truetype(font_path, 17))
    region = {"box": [77, 7, 141, 24], "text": "解読率", "translation": "解读率"}
    profile = {"assetName": "gauge.png"}
    result = auto_layout(original, [region], profile)
    assert result["methods"] == ["深色界面高对比字标排版"]
    after = np.asarray(Image.open(io.BytesIO(base64.b64decode(result["image"]))))
    before = np.asarray(original)
    graphic = (np.ptp(before[..., :3], axis=2) > 43) | (before[..., 3] == 0)
    assert np.array_equal(after[graphic], before[graphic])
    assert np.count_nonzero(np.any(before != after, axis=2)) > 0
    same = auto_layout(original, [{**region, "translation": region["text"]}], profile)
    assert same["unchanged"] and "image" not in same


def test_colored_panel_preserves_numeric_suffix_and_protected_icons():
    native = worker.__globals__
    rows, columns = np.indices((100, 250))
    level = 20 + columns // 27 + rows // 17
    backdrop = np.stack((level + 10, level, level + 11, np.full_like(level, 255)), axis=2).astype(np.uint8)
    original = Image.fromarray(backdrop)
    draw = ImageDraw.Draw(original)
    font_path = r"C:\Windows\Fonts\msyh.ttc"
    font = ImageFont.truetype(font_path, 15)
    draw.text((24, 35), "理性", font=font, fill=(132, 170, 255, 255), stroke_width=1, stroke_fill="#100c12")
    draw.text((59, 35), "100", font=font, fill="white", stroke_width=1, stroke_fill="#100c12")
    draw.rectangle((111, 40, 120, 48), fill="#ff00c8")
    draw.line((20, 42, 20, 48), fill=(132, 170, 255, 255))
    original_pixels = np.asarray(original)
    label = {"box": [22, 36, 90, 57], "text": "理性 100", "translation": "理性值：100"}
    icon = (110, 39, 121, 49)
    patch = native["colored_panel_patch"](original_pixels, label, [icon], font_path)
    assert patch is not None
    result = original.copy()
    result.paste(patch[1], patch[0])
    output = np.asarray(result)
    assert np.array_equal(output[39:49, 110:121], original_pixels[39:49, 110:121])
    assert np.array_equal(output[:, :22], original_pixels[:, :22]), "A separate blue icon must stay intact"
    assert not np.array_equal(output[36:57, 22:90], original_pixels[36:57, 22:90])
    assert native["colored_panel_patch"](original_pixels, {**label, "translation": "理性值：90"}, [icon], font_path) is None
    assert native["colored_panel_patch"](original_pixels, label, [(25, 38, 37, 55)], font_path) is None


def test_keeps_caption_pixels_when_banner_shadow_overlaps():
    native = worker.__globals__
    original = np.full((82, 104, 4), (32, 23, 38, 255), dtype=np.uint8)
    original[29:33, 12:44] = (0, 0, 0, 90)
    source = Image.fromarray(original)
    candidate = original.copy()
    candidate[23:27, 14:42] = (245, 245, 245, 255)
    candidate[29:33, 12:44, 3] = 140
    region = {"box": [8, 14, 78, 34], "text": "町の外", "translation": "城外"}
    profile = {"assetName": "town.png", "protectBoxes": [[10, 29, 64, 46]]}

    def prepared(*_):
        return (0, 0), Image.fromarray(candidate), "渐变横幅修补与排字"

    with patch.dict(native, {"paint_opaque_label": prepared}):
        result = native["automatic_layout"](source, [region], profile, "")
        assert result["renderedBoxes"] == [[14, 23, 42, 27]]
        with Image.open(io.BytesIO(base64.b64decode(result["image"]))) as output:
            assert np.array_equal(np.asarray(output)[29:46], original[29:46])
        candidate[23:27, 14:42] = original[23:27, 14:42]
        assert native["automatic_layout"](source, [region], profile, "") == {}
        candidate[23:27, 14:42] = (245, 245, 245, 255)
        candidate[30, 15, :3] = (220, 220, 220)
        assert native["automatic_layout"](source, [region], profile, "") == {}


def test_multiregion_position_recovery_preserves_other_text():
    native = worker.__globals__
    source = Image.new("RGBA", (104, 68), (30, 22, 32, 255))
    boxes = [[2, 2, 20, 14], [24, 2, 45, 14], [48, 2, 69, 14], [77, 2, 98, 14]]
    regions = [{"box": box, "text": "変更", "translation": "变更"} for box in boxes]
    regions[-1]["manualWorkflow"] = True
    attempts = []

    def existing_lines(_source, output, _regions, _occupied, rendered, _font):
        output[2:13, 3:4] = (210, 210, 210, 255)
        rendered[0] = [3, 2, 4, 13]
        return 1

    def recover(_source, box, _text, _font):
        attempts.append(box)
        left = 26 if box == boxes[1] else 68
        return (left, 3), Image.new("RGBA", (4, 5), (190, 190, 190, 255)), "位置校正"

    with patch.dict(native, {"adjacent_panel_lines": existing_lines, "recover_opaque_label": recover}):
        result = native["automatic_layout"](source, regions, {"assetName": "panel.png", "protectBoxes": [[70, 2, 75, 12]]},
                                            "C:/Windows/Fonts/msyhbd.ttc")
    assert attempts == boxes[1:3]
    assert result["renderedBoxes"] == [[3, 2, 4, 13], [26, 3, 30, 8], None, None]
    with Image.open(io.BytesIO(base64.b64decode(result["image"]))) as output:
        assert output.getpixel((71, 5)) == source.getpixel((71, 5))


def main():
    source = Image.new("RGBA", (18, 12), "white")
    payload = {
        "image": base64.b64encode(worker.__globals__["png"](source)).decode("ascii"),
        "mode": "model",
        "directory": "",
        "steps": 20,
        "regions": [
            {"box": [0, 0, 9, 8], "translation": "花字", "workflow": "2511"},
            {"box": [6, 0, 14, 8], "translation": "开始", "workflow": "turbo"},
            {"box": [14, 0, 18, 8], "translation": "保存", "workflow": "turbo"},
        ],
        "profile": {"kind": "auto", "seed": 42, "workflows": {
            "turbo": {"kind": "turbo", "steps": 8}, "2511": {"kind": "2511", "steps": 20},
        }},
    }
    with patch.dict(worker.__globals__, {"ready": ready, "render": render, "emit": emit, "program_layer": draft}):
        asyncio.run(worker(payload))
    assert calls == [("turbo", "开始", 8, 42), ("turbo", "保存", 8, 42), ("2511", "花字", 20, 42)], calls
    kind, result = events[-1]
    assert kind == "result" and result["workflowMs"] == 360
    output = Image.open(io.BytesIO(base64.b64decode(result["image"])))
    assert output.getpixel((2, 2)) == (0, 128, 0, 255)
    assert output.getpixel((7, 2)) == (255, 0, 0, 255), "overlap still follows the original paste order"
    assert output.getpixel((16, 6)) == (255, 0, 0, 255)
    assert output.crop((0, 8, 18, 12)).tobytes() == source.crop((0, 8, 18, 12)).tobytes()
    transparent = Image.new("RGBA", (18, 12))
    ImageDraw.Draw(transparent).rectangle((2, 1, 12, 6), fill="white")
    payload["image"] = base64.b64encode(worker.__globals__["png"](transparent)).decode("ascii")
    calls.clear()
    with patch.dict(worker.__globals__, {"ready": ready, "render": render, "emit": emit, "program_layer": draft}):
        try:
            asyncio.run(worker(payload))
        except ValueError as error:
            assert "截断了透明图" in str(error)
        else:
            raise AssertionError("automatic redraw must reject a box that cuts visible artwork")
    assert not calls, calls
    test_auto_layout()
    test_recovers_only_stable_opaque_ink()
    test_single_outline_requires_intact_border_and_background()
    test_bright_control_removes_clipped_strokes_and_protects_outline()
    test_colored_panel_preserves_numeric_suffix_and_protected_icons()
    test_keeps_caption_pixels_when_banner_shadow_overlaps()
    test_multiregion_position_recovery_preserves_other_text()
    test_outlined_panel_repairs_only_selected_text()
    test_draft_lettering_uses_fill_instead_of_outline()
    test_mixed_local_and_model()
    test_grouped_panel_uses_one_masked_repair()
    test_multiline_panel_recovers_gradient_under_old_letters()
    test_connected_outline_requires_two_intact_rows()
    test_dense_panel_keeps_already_translated_stats()
    test_stat_outline_only_replaces_the_changed_label()
    test_native_outline_uses_only_an_aligned_label_pair()
    test_outline_short_caption_keeps_existing_patches()
    test_flanked_outline_finds_the_full_colored_caption()
    test_bottom_panel_preserves_the_image_edge()
    test_resume_cached_text_regions()
    test_cancel_only_owned_job()
    test_category_graphs()
    test_native_text_redraw_reuses_identical_references(11, "texture", 1.0)
    test_native_text_redraw_reuses_identical_references(23, "lettering", 1.0)
    test_native_text_redraw_reuses_identical_references(23, "texture", .25)
    test_native_text_redraw_reuses_identical_references(23, "texture", .25, True)
    test_auto_step_reuse_requires_supported_node_and_compact_reference()
    test_graph_progress_reports_real_stages()
    print("PASS model dispatch and category parameters, clipped artwork rejection, transparent annotations, opaque labels and detached logo captions")


if __name__ == "__main__":
    main()
