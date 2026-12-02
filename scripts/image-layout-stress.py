"""Exercise the desktop layout worker with expanded menu labels. Run with its Python environment."""
import argparse
import asyncio
import base64
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import sys
from unittest.mock import patch

import numpy as np
from PIL import Image, ImageDraw, ImageFont


ROOT = Path(__file__).resolve().parents[1]
FONT = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts/msyh.ttc"
# These are the RPG escapes and numbered arguments in the fixture.
CONTROL = re.compile(r"(\\[A-Za-z]+\[\d+\]|%\d+)")
ACCENTS = str.maketrans("aeiouAEIOU", "àëïöüÀËÏÖÜ")


def expand(text):
    pieces = CONTROL.split(text)
    for index in range(0, len(pieces), 2):
        pieces[index] = re.sub(r"[AEIOUaeiou]", lambda m: m[0] * 2, pieces[index]).translate(ACCENTS)
    result = "".join(pieces)
    assert CONTROL.findall(result) == CONTROL.findall(text)
    return result


def png_bytes(image):
    output = io.BytesIO()
    image.save(output, "PNG")
    return output.getvalue()


def measure(worker, name, text, size, expected_lines, output):
    width, height = size
    box = [12, 12, 12 + width, 12 + height]
    left, top, right, bottom = box
    adjacent = [right + 2, top, right + 85, bottom]
    clean = Image.new("RGBA", (right + 98, bottom + 12), "#e0e6ec")
    draw = ImageDraw.Draw(clean)
    draw.rectangle(adjacent, fill="#283f54")
    fixture_font = ImageFont.truetype(str(FONT), 16)
    draw.text((adjacent[0] + 4, top + 4), "NEXT", fill="white", font=fixture_font)
    source = clean.copy()
    source_label = "Load" if "\n" not in text else "Load\nSlot"
    ImageDraw.Draw(source).multiline_text((left + 4, top + 4), source_label, font=fixture_font, fill="#101925")
    translation = expand(text)
    encode = lambda image: base64.b64encode(png_bytes(image)).decode("ascii")
    payload = {"mode": "layout", "steps": 1, "image": encode(source),
               "regions": [{"box": box, "text": source_label, "translation": translation}],
               "profile": {"assetName": name + ".png", "cleanImage": encode(clean), "occupiedBoxes": [box, adjacent]}}
    events, draw_calls = [], []
    original_draw = ImageDraw.ImageDraw.text

    def trace(draw, xy, value, *args, **kwargs):
        if value:
            bounds = draw.textbbox(xy, value, font=kwargs["font"], stroke_width=kwargs.get("stroke_width", 0))
            draw_calls.append({"text": value, "bounds": bounds})
        return original_draw(draw, xy, value, *args, **kwargs)

    info = {"id": name, "source": text, "expanded": translation, "box": box, "protectedNeighbor": adjacent}
    if output:
        source.save(output / (name + "-input.png"))
    with patch.object(worker, "emit", lambda kind, value: events.append((kind, value))), patch.object(ImageDraw.ImageDraw, "text", trace):
        try:
            asyncio.run(worker.run(payload))
        except ValueError as error:
            assert expected_lines == 0 and "区域 1" in str(error) and "可读字号" in str(error), (name, str(error))
            assert not any(kind == "result" for kind, _ in events)
            return {**info, "status": "overflow-rejected", "reason": str(error)}

    data = next(value for kind, value in events if kind == "result")
    with Image.open(io.BytesIO(base64.b64decode(data["image"]))) as result:
        pixels = np.asarray(result.convert("RGBA"))
        if output:
            result.save(output / (name + "-render.png"))
    assert len(draw_calls) == expected_lines, (name, draw_calls)
    assert "".join(call["text"] for call in draw_calls) == translation.replace("\n", ""), (name, draw_calls)
    if "\n" in translation:
        assert [call["text"] for call in draw_calls] == translation.split("\n")
    if name in ("auto-wrap", "combining-marks"):
        words = [word for call in draw_calls for word in call["text"].split()]
        assert words == translation.split(), (name, words)
    for call in draw_calls:
        x0, y0, x1, y1 = call["bounds"]
        assert 0 <= x0 < x1 <= width and 0 <= y0 < y1 <= height, (name, call)
    for previous, current in zip(draw_calls, draw_calls[1:]):
        assert previous["bounds"][3] <= current["bounds"][1], (name, previous, current)
    changes = np.any(pixels != np.asarray(source), axis=2)
    neighbor_changes = int(changes[top:bottom, adjacent[0]:adjacent[2]].sum())
    changes[top:bottom, left:right] = False
    assert neighbor_changes == 0 and not changes.any(), name
    ink = np.any(pixels[top:bottom, left:right] != np.asarray(clean)[top:bottom, left:right], axis=2)
    assert ink.any() and not (ink[0].any() or ink[-1].any() or ink[:, 0].any() or ink[:, -1].any()), name
    return {**info, "status": "rendered", "drawnLines": draw_calls, "outsideChangedPixels": int(changes.sum()),
            "neighborChangedPixels": neighbor_changes, "edgeInkPixels": 0}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, help="directory for PNG inputs, results and JSON measurements")
    output = parser.parse_args().output
    if output:
        output.mkdir(parents=True, exist_ok=True)
    spec = importlib.util.spec_from_file_location("style_redraw", ROOT / "frontend/src-tauri/src/style_redraw.py")
    worker = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(worker)
    assert list(worker.game_layout_parts("薬Café-au-lait×3錠")) == ["薬", "Café-au-lait", "×", "3", "錠"]
    cases = [
        ("button", "Continue", (118, 32), 1),
        ("multiline", "Save data\nSelect slot", (176, 56), 2),
        ("auto-wrap", "Open saved file", (83, 54), 3),
        ("combining-marks", "Open re\u0301sume\u0301 file", (105, 62), 3),
        ("controls", r"\C[2]Load %1\C[0]", (212, 34), 1),
        ("overflow", "UninterruptedNotification" * 2, (68, 24), 0),
    ]
    rows = [measure(worker, *case, output) for case in cases]
    report = json.dumps(rows, ensure_ascii=False, indent=2)
    if output:
        (output / "layout.json").write_text(report, encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    print(report)


if __name__ == "__main__":
    main()
