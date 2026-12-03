"""Check the style worker's mixed-model dispatch and final compositing."""
import asyncio
import base64
import io
import runpy
from pathlib import Path
from unittest.mock import patch

from PIL import Image, ImageDraw

worker_file = Path(__file__).resolve().parents[1] / "frontend/src-tauri/src/style_redraw.py"
worker = runpy.run_path(str(worker_file))["run"]
events = []
calls = []


async def ready(*_args):
    return None


async def render(_session, crop, _draft, translation, steps, _label, profile, timings, _device):
    calls.append((profile["kind"], translation, steps, profile["seed"]))
    timings.append(steps * 10)
    return Image.new("RGBA", crop.size, {"turbo": "red", "2511": "green"}[profile["kind"]])


def emit(kind, value):
    events.append((kind, value))


def draft(crop, *_args):
    return crop.copy(), crop.copy()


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
    print("PASS grouped Turbo and 2511 redraw, per-region sampling, overlap order and untouched pixels")


if __name__ == "__main__":
    main()
