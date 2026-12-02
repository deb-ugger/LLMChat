"""Exercise the real masked-repair loop with a deterministic ComfyUI graph fixture."""
import ast
import asyncio
import hashlib
import io
import json
import os
import tempfile
import uuid
from contextlib import asynccontextmanager
from functools import lru_cache
from pathlib import Path
from types import SimpleNamespace

import numpy as np
from PIL import Image

worker = Path(__file__).resolve().parents[1] / "frontend/src-tauri/src/style_redraw.py"
names = {"repair_mosaic", "mosaic_patch_cache_path", "mosaic_patch_cache_signature",
         "read_mosaic_patch_cache", "write_mosaic_patch_cache", "trim_mosaic_patch_cache", "mosaic_worker_digest"}
tree = ast.parse(worker.read_text(encoding="utf-8"))
namespace = dict(globals(), __file__=str(worker), MOSAIC_WORKFLOW_KEYS={"2511": "test-workflow"})
exec(compile(ast.Module(body=[node for node in tree.body if getattr(node, "name", "") in names], type_ignores=[]),
             str(worker), "exec"), namespace)


def areas(original, regions, _profile):
    return [(tuple(box), original.crop(box), np.ones((box[3] - box[1], box[2] - box[0]), dtype=bool),
             Image.new("L", (box[2] - box[0], box[3] - box[1]), 255), None) for box in regions]


@asynccontextmanager
async def session(**_kwargs):
    yield object()


@asynccontextmanager
async def benchmark_storage(*_args):
    yield None, None


async def noop(*_args, **_kwargs):
    pass


async def empty_history(*_args):
    return None, None


async def graph(original, regions, profile, steps, upload, indices):
    return tuple(indices), [f"region_{index}_15" for index in indices]


result = io.BytesIO()
Image.new("RGB", (4, 4), "blue").save(result, format="PNG")
blue = result.getvalue()
requests = []


async def run_graph(_session, selected, _alias, _label, _timing, submitted, **_kwargs):
    requests.append(selected)
    submitted.append("test")
    return blue, {}


async def extra_image(*_args, **_kwargs):
    return blue


namespace.update(aiohttp=SimpleNamespace(ClientSession=session, ClientTimeout=lambda **kwargs: kwargs),
                 validate_mosaic_weights=lambda *_: None, mosaic_target_prompt=lambda _profile: "prompt",
                 mosaic_redraw_areas=areas, mosaic_redraw_diagnostic=lambda *_, **__: None, emit=lambda *_: None,
                 ready=noop, benchmark_redraw_storage=benchmark_storage, recover_image_graph=empty_history,
                 mosaic_region_graphs=graph, run_image_graph=run_graph, read_graph_history=noop,
                 graph_history_image=extra_image, check_mosaic_cancel=noop,
                 match_mosaic_colors=lambda _crop, restored, *_: restored)


async def check(root):
    model_dir = root / "ComfyUI" / "models"
    for name in ("unet/model", "clip/clip", "vae/vae"):
        file = model_dir / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(b"first model")
    profile = {"kind": "2511", "model": "model", "clip": "clip", "vae": "vae", "seed": 3}
    regions = [[1, 1, 5, 5], [14, 12, 18, 16]]
    data = {"directory": str(root), "profile": profile, "regions": regions}
    original = Image.new("RGBA", (24, 24), "white")
    repair = namespace["repair_mosaic"]
    first = await repair(original, data, 4, {})
    assert requests == [(0, 1)] and first.getpixel((2, 2))[:3] == (0, 0, 255)

    original.putpixel((23, 23), (7, 8, 9, 255))
    reused = await repair(original, data, 4, {})
    assert requests == [(0, 1)] and reused.getpixel((23, 23)) == (7, 8, 9, 255)

    regions[1][2] += 1
    changed = await repair(original, data, 4, {})
    assert requests[-1] == (1,) and len(requests) == 2
    assert changed.getpixel((18, 13))[:3] == (0, 0, 255)

    cache = root / "ComfyUI" / "user" / "llmchat-mosaic-regions"
    signature = namespace["mosaic_patch_cache_signature"](root, profile, 4)
    one = namespace["mosaic_patch_cache_path"](cache, signature, areas(original, regions, profile)[0], None)
    one.unlink()
    await repair(original, data, 4, {})
    assert requests[-1] == (0,) and len(requests) == 3
    one.write_bytes(b"not a PNG")
    await repair(original, data, 4, {})
    assert requests[-1] == (0,) and len(requests) == 4

    (model_dir / "unet/model").write_bytes(b"updated weights with a new size")
    await repair(original, data, 4, {})
    assert requests[-1] == (0, 1) and len(requests) == 5

    profile["benchmark"] = True
    await repair(original, data, 4, {})
    assert requests[-1] == (0, 1) and len(requests) == 6
    print("蒙版增量通过：首次 2 区域，同输入 0，改一个蒙版 1，缺失和损坏缓存各 1，权重变化和测速各 2。")


with tempfile.TemporaryDirectory(prefix="llmchat-mosaic-reuse-") as directory:
    asyncio.run(check(Path(directory)))
