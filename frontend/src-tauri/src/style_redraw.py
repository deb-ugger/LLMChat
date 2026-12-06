"""Single-image ComfyUI redraw worker. stdin/stdout use UTF-8 JSON lines."""
import asyncio
import base64
import hashlib
import io
import os
import json
import re
import shutil
from contextlib import asynccontextmanager, suppress
from functools import lru_cache
from pathlib import Path
import secrets
import sys
import threading
import time
import uuid

import aiohttp
import numpy as np
from PIL import Image

BASE = "http://127.0.0.1:8188"
EASY_CACHE_SETTINGS = {"reuse_threshold": .20, "start_percent": .15, "end_percent": .95}


def emit(kind, value):
    print(json.dumps({"type": kind, "value": value}, ensure_ascii=True), flush=True)


def mosaic_redraw_diagnostic(stage, **fields):
    emit("diagnostic", json.dumps({"stage": stage, **fields}, separators=(",", ":")))


def png(image):
    buffer = io.BytesIO()
    image.save(buffer, "PNG")
    return buffer.getvalue()


async def request(session, method, route, **kwargs):
    async with session.request(method, BASE + route, allow_redirects=False, **kwargs) as response:
        if response.status != 200:
            raise RuntimeError(f"ComfyUI {route} ({response.status}) {str(await response.text())[:1400]}")
        if route == "/view":
            return await response.read()
        return await response.json()


async def supports_easy_cache(session):
    try:
        data = await asyncio.wait_for(request(session, "GET", "/object_info/EasyCache"), 3)
    except (aiohttp.ClientError, asyncio.TimeoutError, RuntimeError, ValueError):
        return False
    if not isinstance(data, dict):
        return False
    inputs = data.get("EasyCache", {}).get("input", {}).get("required", {})
    return {"model", "verbose", *EASY_CACHE_SETTINGS}.issubset(inputs)


def mosaic_cancelled(cancel_path):
    return cancel_path and Path(cancel_path).exists()


async def check_mosaic_cancel(session, cancel_path, prompt_id=None):
    if mosaic_cancelled(cancel_path):
        if prompt_id:
            await asyncio.wait_for(request(session, "POST", f"/api/jobs/{prompt_id}/cancel"), 5)
        raise RuntimeError("重绘任务已取消")


async def ready(session, root, cancel_path=None, report_gpu=False, gpu_config=None):
    await check_mosaic_cancel(session, cancel_path)
    try:
        stats = await request(session, "GET", "/system_stats")
    except aiohttp.ClientConnectorError:
        main = root / "ComfyUI" / "main.py"
        if not main.is_file():
            raise ValueError("请在模块设置中选择 ComfyUI 便携版目录")
        emit("status", "正在启动本地 ComfyUI")
        log_path = root / "llmchat-comfy.log"
        emit("comfy-start", "")
        for _ in range(180):
            await asyncio.sleep(1)
            await check_mosaic_cancel(session, cancel_path)
            emit("comfy-poll", "")
            try:
                stats = await request(session, "GET", "/system_stats")
                break
            except aiohttp.ClientConnectorError:
                continue
        else:
            raise TimeoutError(f"ComfyUI 启动超时，日志：{log_path}")
    if "system" not in stats:
        raise RuntimeError("8188 端口上的服务不是 ComfyUI")
    argv = stats["system"].get("argv", [])
    if argv and Path(argv[0]).is_absolute() and Path(argv[0]).resolve() != (root / "ComfyUI/main.py").resolve():
        raise RuntimeError("8188 端口上的 ComfyUI 不属于所选目录，请切换目录或退出该实例后重试")
    if gpu_config is not None:
        gpu_config["confirmed"] = comfy_device_matches(stats.get("devices"), gpu_config["name"])
    if report_gpu:
        mosaic_redraw_diagnostic("comfy_ready", devices=[
            {key: device.get(key) for key in ("type", "vram_total", "vram_free", "torch_vram_total", "torch_vram_free")}
            for device in stats.get("devices", [])
        ])
    return argv


def comfy_device_matches(devices, expected):
    if not isinstance(devices, list) or len(devices) != 1:
        return False
    device = devices[0]
    if not isinstance(device, dict) or device.get("type") != "cuda" or device.get("index") != 0:
        return False
    name = device.get("name")
    return isinstance(name, str) and name.removeprefix("cuda:0 ").split(" : ", 1)[0] == expected


@asynccontextmanager
async def comfy_gpu_slot(gpu_endpoint, cancel_path, label):
    if not gpu_endpoint:
        yield
        return
    await check_mosaic_cancel(None, cancel_path)
    port, token = gpu_endpoint.split(":", 1)
    try:
        reader, writer = await asyncio.wait_for(asyncio.open_connection("127.0.0.1", int(port)), 2)
    except (OSError, asyncio.TimeoutError) as error:
        raise RuntimeError("无法连接本地 GPU 调度") from error
    try:
        writer.write(f"{token} comfy\n".encode("ascii"))
        await writer.drain()
        shown = False
        while True:
            await check_mosaic_cancel(None, cancel_path)
            try:
                reply = await asyncio.wait_for(reader.read(1), .2)
            except asyncio.TimeoutError:
                if not shown:
                    emit("status", f"{label} · 正在等待同一 GPU 上的任务完成")
                    shown = True
                continue
            if reply == b"~":
                emit("status", f"{label} · 正在释放 Ollama 模型显存")
                shown = True
            elif reply == b"!":
                emit("status", f"{label} · Ollama 未及时释放显存，重绘可能变慢")
            else:
                break
        if reply != b"+":
            raise RuntimeError("无法取得本地 GPU 调度许可")
        await check_mosaic_cancel(None, cancel_path)
        yield
    finally:
        writer.close()
        with suppress(OSError):
            await writer.wait_closed()


async def wait_for_own_comfy_job(session, client, cancel_path):
    deadline = time.monotonic() + 3600
    missing = 0
    cancel_sent = set()
    while time.monotonic() < deadline:
        try:
            queue = await asyncio.wait_for(request(session, "GET", "/queue"), 5)
        except aiohttp.ClientConnectorError:
            return  # The local server has stopped accepting connections.
        except (aiohttp.ClientConnectionError, asyncio.TimeoutError):
            missing = 0
        else:
            own_jobs = [job[1] for job in (*queue["queue_running"], *queue["queue_pending"])
                        if job[3].get("client_id") == client]
            if mosaic_cancelled(cancel_path):
                for prompt_id in set(own_jobs) - cancel_sent:
                    try:
                        await asyncio.wait_for(request(session, "POST", f"/api/jobs/{prompt_id}/cancel"), 5)
                    except (aiohttp.ClientConnectionError, asyncio.TimeoutError):
                        pass
                    else:
                        cancel_sent.add(prompt_id)
            missing = 0 if own_jobs else missing + 1
            if missing >= 3:
                return
        await asyncio.sleep(.25)


def workflow(upload, reference, translation, steps, matte, profile, edit_prompt=None):
    text = f"Replace the lettering in this image with exactly this Chinese text: «{translation}». Image 1 is the authoritative Chinese glyph draft. Keep its glyphs, layout, scale and tilt. Use image 2 only for ink style. Match the original calligraphic strokes, colors, outline, orientation and layout. Do not add any extra words."
    if edit_prompt:
        text = edit_prompt
    if matte:
        text += f" Keep the background perfectly flat solid RGB{matte}."
    guidance = {
        "texture": "Keep the panel borders, ornaments, icons and background texture. Change only the existing lettering.",
        "lettering": "Match the original ink texture, directional strokes, highlights and outline. Preserve every decorative element outside the glyphs.",
    }.get(profile.get("category"))
    if guidance and edit_prompt is None:
        text += " " + guidance
    def node(kind, **inputs):
        return {"class_type": kind, "inputs": inputs}
    def encode(prompt):
        images = {"image1": ["5", 0]}
        if reference is not None:
            images["image2"] = ["16", 0]
        return node("TextEncodeQwenImageEditPlus", clip=["2", 0], vae=["3", 0], prompt=prompt, **images)
    def condition(source):
        return node("FluxKontextMultiReferenceLatentMethod", reference_latents_method="index_timestep_zero", conditioning=[source, 0])
    kind = profile["kind"]
    if kind == "custom":
        graph = json.loads(profile["graph"])
        if "nodes" in graph or not all(isinstance(n, dict) and "class_type" in n for n in graph.values()):
            raise ValueError("请导入 ComfyUI 导出的 API 格式工作流")
        tokens = {"{{draft}}": upload, "{{original}}": reference, "{{translation}}": translation,
                  "{{prompt}}": text, "{{steps}}": steps, "{{model}}": profile["model"],
                  "{{clip}}": profile["clip"], "{{vae}}": profile["vae"]}
        present = set()
        for n in graph.values():
            for field, value in n["inputs"].items():
                if isinstance(value, str) and value in tokens:
                    n["inputs"][field] = tokens[value]
                    present.add(value)
        if "{{draft}}" not in present or not present.intersection(("{{prompt}}", "{{translation}}")):
            raise ValueError("工作流需要 {{draft}} 和 {{prompt}} 或 {{translation}} 输入")
        return graph
    if kind == "turbo":
        if reference is None and not edit_prompt:
            text = (f"The input is finished lettering on a solid RGB{matte} background. "
                    "Very subtly refine the existing ink color and texture in its current palette. "
                    "Keep the exact glyph shapes, line breaks, position and slant. Preserve the exact background.")
        graph = {
            "1": node("UNETLoader", unet_name=profile["model"], weight_dtype="default"),
            "2": node("CLIPLoader", clip_name=profile["clip"], type="qwen_image", device="default"),
            "3": node("VAELoader", vae_name=profile["vae"]),
            "4": node("LoadImage", image=upload),
            "5": node("TextEncodeQwenImage21", clip=["2",0], vae=["3",0], prompt=text, negative_prompt="",
                      resolution=profile.get("resolution", 1024), **{"images.image_1":["4",0]}),
            "6": node("QwenImage21Cache", model=["1",0], device="auto", dtype="default"),
            "7": node("CFGGuider", model=["6",0], positive=["5",0], negative=["5",1], cfg=profile.get("cfg", 1.0)),
            "8": node("RandomNoise", noise_seed=profile.get("seed", secrets.randbits(48))),
            "9": node("KSamplerSelect", sampler_name="euler"),
            "10": node("ManualSigmas", sigmas="1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0"),
            "13": node("SamplerCustomAdvanced", noise=["8",0], guider=["7",0], sampler=["9",0], sigmas=["10",0], latent_image=["5",2]),
            "14": node("VAEDecode", samples=["13",0], vae=["3",0]), "15": node("PreviewImage", images=["14",0]),
        }
        if reference is not None:
            graph["16"] = node("LoadImage", image=reference)
            graph["5"]["inputs"]["images.image_2"] = ["16",0]
        return graph
    graph = {
        **({"16": node("LoadImage", image=reference)} if reference is not None else {}),
        "1": node("UnetLoaderGGUF", unet_name=profile["model"]),
        "2": node("CLIPLoader", clip_name=profile["clip"], type="qwen_image", device="default"),
        "3": node("VAELoader", vae_name=profile["vae"]),
        "4": node("LoadImage", image=upload),
        "5": node("FluxKontextImageScale", image=["4", 0]),
        "6": encode(text), "7": encode(""),
        "8": condition("6"), "9": condition("7"),
        "10": node("ModelSamplingAuraFlow", shift=3.1, model=["1", 0]),
        "11": node("CFGNorm", strength=1.0, model=["10", 0]),
        "12": node("VAEEncode", pixels=["5", 0], vae=["3", 0]),
        "13": node("KSampler", seed=profile.get("seed", secrets.randbits(48)), steps=steps,
                   cfg=profile.get("cfg", 4.0), sampler_name="euler", scheduler="simple",
                   denoise=profile.get("denoise", 1.0), model=["11", 0], positive=["8", 0], negative=["9", 0], latent_image=["12", 0]),
        "14": node("VAEDecode", samples=["13", 0], vae=["3", 0]),
        "15": node("PreviewImage", images=["14", 0]),
    }
    if "resolution" in profile:
        graph["5"] = node("ImageScaleToTotalPixels", image=["4", 0], upscale_method="lanczos",
                          megapixels=(profile["resolution"] / 1024) ** 2, resolution_steps=8)
    if kind == "2511-lightning":
        graph["29"] = node("LoraLoaderModelOnly", model=["1", 0],
                           lora_name=EDIT_LIGHTNING_LORA, strength_model=1.0)
        graph["10"]["inputs"]["model"] = ["29", 0]
        graph["13"]["inputs"].update(steps=4, cfg=1.0)
    return graph


def prepare(crop):
    pixels = np.asarray(crop)
    if pixels[:, :, 3].min() == 255:
        return crop.convert("RGB"), None
    visible = pixels[:, :, :3][pixels[:, :, 3] > 64].astype(np.int16)
    colors = [(0, 255, 0), (255, 0, 255), (0, 255, 255)]
    matte = max(colors, key=lambda c: np.percentile(np.abs(visible - c).max(axis=1), 5)) if visible.size else colors[0]
    backdrop = Image.new("RGBA", crop.size, matte + (255,))
    return Image.alpha_composite(backdrop, crop).convert("RGB"), matte


def extract(result, matte, size):
    layer = result.convert("RGBA")
    if matte:
        pixels = np.asarray(layer, dtype=np.float32)
        rgb = pixels[:, :, :3]
        # ComfyUI can return the key color at a lower brightness than the input.
        key_channels = np.asarray(matte) == 255
        brightness = np.clip(rgb[:, :, key_channels].mean(axis=2, keepdims=True), 192, 255)
        bg = brightness * key_channels
        distance = np.max(np.abs(rgb - bg), axis=2, keepdims=True)
        key_alpha = np.clip((distance - 48) / 80, 0, 1)
        foreground = np.clip((rgb - bg * (1 - key_alpha)) / np.maximum(key_alpha, 0.001), 0, 255)
        alpha = pixels[:, :, 3:4] * key_alpha
        layer = Image.fromarray(np.concatenate((foreground, alpha), axis=2).astype(np.uint8))
    return layer.resize(size, Image.Resampling.LANCZOS)


async def upload_image(session, reference, kind="temp", filename=None, subfolder=None):
    form = aiohttp.FormData()
    form.add_field("type", kind)
    if subfolder:
        form.add_field("subfolder", subfolder)
    form.add_field("image", png(reference), filename=filename or f"llmchat-{uuid.uuid4().hex}.png", content_type="image/png")
    uploaded = await request(session, "POST", "/upload/image", data=form)
    name = "/".join(filter(None, [uploaded.get("subfolder"), uploaded["name"]]))
    if uploaded.get("type") == "temp":
        name += " [temp]"
    return name


def workflow_input_name(name):
    stem = Path(str(name)).stem[:120]
    stem = "".join(c if c not in '<>:"/\\|?*' and ord(c) >= 32 else "_" for c in stem).strip(" .")
    return f"llmchat-{stem}.png" if stem else None


def refine_transparent_lettering(draft, layer, protected):
    result = np.array(draft)
    model = np.asarray(layer, dtype=np.float32)
    guide_alpha = np.where(protected, 0, result[:, :, 3]).astype(np.float32)
    overlap = np.minimum(guide_alpha, model[:, :, 3])
    if overlap.sum() < guide_alpha.sum() * .25:
        raise ValueError("模型笔画与中文字形底稿偏差过大，请采用程序版或重新生成")

    # Keep a single glyph silhouette. Transfer ink variation only where the model covers the draft.
    ink = result[:, :, :3].astype(np.float32)
    tone_delta = np.clip(model[:, :, :3] - ink, -48, 48)
    result[:, :, :3] = np.rint(ink + tone_delta * (overlap[:, :, None] / 510)).astype(np.uint8)
    return Image.fromarray(result)


def preserve_smooth_lettering_background(crop, layer):
    from scipy import ndimage

    def surface_and_ink(rgb):
        h, w = rgb.shape[:2]
        n = max(1, min(3, h // 5, w // 5))
        upper_left = np.median(rgb[:n, :n], axis=(0, 1))
        upper_right = np.median(rgb[:n, -n:], axis=(0, 1))
        lower_left = np.median(rgb[-n:, :n], axis=(0, 1))
        lower_right = np.median(rgb[-n:, -n:], axis=(0, 1))
        left_to_right = np.linspace(0, 1, w)[None, :, None]
        top_to_bottom = np.linspace(0, 1, h)[:, None, None]
        upper = upper_left + left_to_right * (upper_right - upper_left)
        lower = lower_left + left_to_right * (lower_right - lower_left)
        surface = upper + top_to_bottom * (lower - upper)
        contrast = np.abs(rgb - surface).max(axis=2)
        edge = np.r_[contrast[0], contrast[-1], contrast[:, 0], contrast[:, -1]]
        if np.percentile(edge, 95) > 11:
            return None
        groups, _ = ndimage.label(contrast > 14, np.ones((3, 3)))
        letters = np.unique(groups[contrast > 37])
        ink = np.isin(groups, letters[letters != 0])
        if not ink.any() or ink.mean() > .45 or ink[[0, -1]].any() or ink[:, [0, -1]].any():
            return None
        return surface, ink

    source = np.array(crop)
    candidate = np.asarray(layer)[:, :, :3].astype(np.float32)
    old = surface_and_ink(source[:, :, :3].astype(np.float32))
    new = surface_and_ink(candidate)
    if old is None or new is None:
        return layer
    original_surface, erase = old
    candidate_surface, ink = new
    source[erase, :3] = np.rint(original_surface[erase]).astype(np.uint8)
    source[ink, :3] = np.clip(np.rint(original_surface[ink] + candidate[ink] - candidate_surface[ink]), 0, 255).astype(np.uint8)
    return Image.fromarray(source)


def text_redraw_reference_area(crop, profile, translation, transparent):
    if (profile["kind"] == "2511" and profile.get("category") == "texture" and not transparent
            and 17 <= crop.height <= 36 and len(translation.splitlines()) == 1 and len(translation) <= 24):
        return .25
    return 1.0


def share_qwen_edit_reference_latents(graph, megapixels=1.0):
    positive = graph["6"]["inputs"]
    vae = positive.pop("vae")
    del graph["7"]["inputs"]["vae"]
    references = []
    next_id = 40
    # TextEncodeQwenImageEditPlus normally builds the same reference latents for both prompts.
    # Keep the same resize method and reference order for both prompts.
    for key in ("image1", "image2", "image3"):
        if key not in positive:
            continue
        scale_id, encode_id = str(next_id), str(next_id + 1)
        next_id += 2
        graph[scale_id] = {"class_type": "ImageScaleToTotalPixels", "inputs": {
            "image": positive[key], "upscale_method": "area", "megapixels": megapixels, "resolution_steps": 8}}
        graph[encode_id] = {"class_type": "VAEEncode", "inputs": {"pixels": [scale_id, 0], "vae": vae}}
        references.append([encode_id, 0])
    for encoder, conditioner in (("6", "8"), ("7", "9")):
        condition = [encoder, 0]
        for latent in references:
            ref_id = str(next_id)
            next_id += 1
            graph[ref_id] = {"class_type": "ReferenceLatent", "inputs": {"conditioning": condition, "latent": latent}}
            condition = [ref_id, 0]
        graph[conditioner]["inputs"]["conditioning"] = condition


async def render(session, crop, draft, translation, steps, label, profile, workflow_times, gpu_endpoint=None, cancel_path=None):
    await check_mosaic_cancel(session, cancel_path)
    reference, matte = prepare(crop)
    if matte:
        backdrop = Image.new("RGBA", draft.size, matte + (255,))
        draft_input = Image.alpha_composite(backdrop, draft).convert("RGB")
    else:
        draft_input = draft.convert("RGB")
    emit("status", f"{label} · 正在上传重绘输入")
    draft_name = await upload_image(session, draft_input)
    await check_mosaic_cancel(session, cancel_path)
    # A complete Japanese reference tends to replace the Chinese draft on transparent sprites.
    ref_name = None if matte and profile["kind"] == "turbo" else await upload_image(session, reference)
    graph = workflow(draft_name, ref_name, translation, steps, matte, profile)
    if profile["kind"] == "2511":
        share_qwen_edit_reference_latents(graph, text_redraw_reference_area(crop, profile, translation, matte is not None))
        if profile.get("reuseSamplerSteps"):
            model = graph["13"]["inputs"]["model"]
            graph["70"] = {"class_type": "EasyCache", "inputs": {"model": model, **EASY_CACHE_SETTINGS, "verbose": False}}
            graph["13"]["inputs"]["model"] = ["70", 0]
    raw, _ = await run_image_graph(session, graph, profile.get("output"), label, workflow_times,
                                   cancel_path=cancel_path, gpu_endpoint=gpu_endpoint, report_stages=True)
    await check_mosaic_cancel(session, cancel_path)
    with Image.open(io.BytesIO(raw)) as output:
        return extract(output, matte, crop.size)


async def read_graph_history(session, prompt_id):
    return (await request(session, "GET", "/history/" + prompt_id)).get(prompt_id)


async def graph_history_image(session, record, output_id, workflow_times, allow_missing=False):
    if record.get("status", {}).get("status_str") == "error":
        raise RuntimeError(str(record["status"].get("messages", []))[-1200:])
    image = record["outputs"][output_id]["images"][0]
    params = {key: image[key] for key in ("filename", "subfolder", "type")}
    if allow_missing:
        async with session.get(BASE + "/view", params=params, allow_redirects=False) as response:
            if response.status == 404:
                return None
            response.raise_for_status()
            raw = await response.read()
    else:
        raw = await request(session, "GET", "/view", params=params)
    start = end = None
    for message in record.get("status", {}).get("messages") or []:
        if not isinstance(message, list) or len(message) != 2 or not isinstance(message[1], dict):
            continue
        event, details = message
        if event == "execution_start":
            start = details.get("timestamp")
        elif event == "execution_success":
            end = details.get("timestamp")
    if isinstance(start, int) and isinstance(end, int) and end >= start:
        workflow_times.append(end - start)
    return raw


async def recover_image_graph(session, prompt_id, output_id, label, workflow_times, cancel_path=None,
                              *, submitted=False, deadline=None, old_history=None):
    if not prompt_id:
        return None, None
    deadline = deadline if deadline is not None else time.monotonic() + 3600
    waiting = False
    missing = 0

    def has_result(record):
        return record and record != old_history and (
            record.get("status", {}).get("status_str") == "success"
            or submitted and record.get("status", {}).get("status_str") == "error"
        )

    while time.monotonic() < deadline:
        try:
            await check_mosaic_cancel(session, cancel_path, prompt_id)
            record = await read_graph_history(session, prompt_id)
            if has_result(record):
                return await graph_history_image(session, record, output_id, workflow_times, allow_missing=True), record
            queue = await request(session, "GET", "/queue")
            jobs = [*queue["queue_running"], *queue["queue_pending"]]
            if any(job[1] == prompt_id for job in jobs):
                missing = 0
            else:
                latest = await read_graph_history(session, prompt_id)
                if has_result(latest):
                    return await graph_history_image(session, latest, output_id, workflow_times, allow_missing=True), latest
                missing += 1
                if not submitted or missing >= 3:
                    return None, latest or record
        except (aiohttp.ClientConnectionError, asyncio.TimeoutError) as error:
            if not submitted:
                raise
            if mosaic_cancelled(cancel_path):
                raise RuntimeError("重绘任务已取消") from error
            missing = 0
        if not waiting:
            emit("status", f"{label} · 正在接回 ComfyUI 中的任务")
            waiting = True
        await asyncio.sleep(1)
    raise TimeoutError("等待 ComfyUI 恢复任务超时")


async def run_image_graph(session, graph, output_id, label, workflow_times, prompt_ids=None,
                          resume_id=None, old_history=None, cancel_path=None, trace=False, gpu_endpoint=None,
                          report_stages=False):
    client = uuid.uuid4().hex
    submitted = []
    async with comfy_gpu_slot(gpu_endpoint, cancel_path, label):
        try:
            return await submit_image_graph(session, graph, output_id, label, workflow_times, prompt_ids,
                                            resume_id, old_history, cancel_path, trace, client, submitted, report_stages)
        except Exception:
            if gpu_endpoint and submitted:
                try:
                    await wait_for_own_comfy_job(session, client, cancel_path)
                except RuntimeError as error:
                    mosaic_redraw_diagnostic("gpu_queue_check_failed", detail=str(error))
            raise


REDRAW_SAMPLER_NODES = {"KSampler", "KSamplerAdvanced", "SamplerCustom", "SamplerCustomAdvanced"}
REDRAW_GRAPH_STAGES = {
    "UNETLoader": "正在加载重绘模型", "UnetLoaderGGUF": "正在加载重绘模型",
    "CLIPLoader": "正在加载文字编码器", "VAELoader": "正在加载图像编码器",
    "TextEncodeQwenImageEditPlus": "正在编码参考图与重绘指令", "TextEncodeQwenImage21": "正在编码参考图与重绘指令",
    "VAEEncode": "正在编码图像", "VAEDecode": "正在解码重绘结果",
    **dict.fromkeys(REDRAW_SAMPLER_NODES, "正在准备采样"),
}


async def submit_image_graph(session, graph, output_id, label, workflow_times, prompt_ids,
                             resume_id, old_history, cancel_path, trace, client, submitted, report_stages):
    outputs = [key for key,n in graph.items() if n["class_type"] in ("PreviewImage","SaveImage","SaveImageAdvanced")]
    output_id = output_id or (outputs[0] if len(outputs)==1 else "")
    if output_id not in graph:
        raise ValueError("请选择工作流的图像输出节点 ID")
    started = time.monotonic()
    pid = resume_id

    def log(stage, **details):
        if trace:
            mosaic_redraw_diagnostic(stage, promptId=pid, elapsedMs=round((time.monotonic() - started) * 1000), **details)

    log("connect")
    async with session.ws_connect(BASE + "/ws", params={"clientId": client}) as ws:
        payload = {"client_id": client, "prompt": graph}
        if resume_id:
            payload["prompt_id"] = resume_id
        await check_mosaic_cancel(session, cancel_path)
        log("submit")
        submitted.append(client)
        job = await request(session, "POST", "/prompt", json=payload)
        pid = job["prompt_id"]
        if prompt_ids is not None:
            prompt_ids.append(pid)
        if trace:
            sampling_steps = sorted({node["inputs"]["steps"] for node in graph.values()
                                     if node["class_type"] == "KSampler"})
            log("queued", samplingSteps=sampling_steps)
        await check_mosaic_cancel(session, cancel_path, pid)
        emit("status", f"{label} · 已提交，等待 ComfyUI")
        last_activity = time.monotonic()
        deadline = last_activity + 3600
        node_type = None
        shown_stage = None
        first_progress = True
        stalled = False
        while time.monotonic() < deadline:
            try:
                packet = await ws.receive(timeout=4)
            except asyncio.TimeoutError:
                packet = None
            except aiohttp.ClientConnectionError:
                log("socket_closed", nodeType=node_type)
                break
            if trace and not stalled and time.monotonic() - last_activity >= 30:
                log("waiting", nodeType=node_type, idleMs=round((time.monotonic() - last_activity) * 1000))
                stalled = True
            await check_mosaic_cancel(session, cancel_path, pid)
            if packet is not None:
                if packet.type in (aiohttp.WSMsgType.CLOSED, aiohttp.WSMsgType.CLOSE, aiohttp.WSMsgType.ERROR):
                    log("socket_closed", nodeType=node_type)
                    break
                if packet.type != aiohttp.WSMsgType.TEXT:
                    continue
                event = packet.json()
                data = event.get("data", {})
                if data.get("prompt_id") != pid:
                    continue
                kind = event["type"]
                if kind in ("executing", "progress"):
                    node_type = graph.get(str(data.get("node")), {}).get("class_type") or node_type
                if report_stages and kind in ("execution_start", "executing"):
                    stage = "ComfyUI 已开始处理" if kind == "execution_start" else REDRAW_GRAPH_STAGES.get(node_type)
                    if stage and stage != shown_stage:
                        emit("status", f"{label} · {stage}")
                        shown_stage = stage
                if trace and kind in ("execution_start", "executing", "progress"):
                    last_activity = time.monotonic()
                    if kind == "execution_start":
                        log("execution_start")
                    if kind == "progress" and first_progress:
                        log("first_progress", nodeType=node_type, step=data["value"], totalSteps=data["max"])
                        first_progress = False
                sampling = node_type in REDRAW_SAMPLER_NODES or node_type not in REDRAW_GRAPH_STAGES
                if kind == "progress" and (not report_stages or sampling):
                    emit("status", f"{label} · 采样 {data['value']} / {data['max']}")
                if kind == "execution_error":
                    log("execution_error", nodeType=node_type)
                    raise RuntimeError(data.get("exception_message") or "ComfyUI 执行失败")
                if kind == "execution_interrupted":
                    log("execution_interrupted", nodeType=node_type)
                    raise RuntimeError("ComfyUI 任务已中止")
                if kind not in ("execution_success", "executing") or data.get("node") is not None:
                    continue
            try:
                record = await read_graph_history(session, pid)
                if record and record != old_history:
                    log("history_ready", status=record.get("status", {}).get("status_str"))
                    return await graph_history_image(session, record, output_id, workflow_times), record
            except (aiohttp.ClientConnectionError, asyncio.TimeoutError):
                break
        else:
            log("wait_timeout", nodeType=node_type)
            raise TimeoutError("等待 ComfyUI 结果超时")
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError("等待 ComfyUI 结果超时")
    log("recovering")
    emit("status", f"{label} · 连接中断，正在查询原任务")
    try:
        raw, record = await asyncio.wait_for(recover_image_graph(
            session, pid, output_id, label, workflow_times, cancel_path,
            submitted=True, deadline=deadline, old_history=old_history,
        ), timeout=remaining)
    except asyncio.TimeoutError as error:
        raise TimeoutError("等待 ComfyUI 恢复任务超时") from error
    if raw is None:
        raise RuntimeError("ComfyUI 队列或历史中未找到原任务的可读结果")
    log("recovered")
    return raw, record


def mosaic_region_boxes(original, regions):
    boxes = [region["box"] for region in regions]
    if not boxes:
        raise ValueError("去码蒙版没有覆盖可编辑像素")
    for left, top, right, bottom in boxes:
        if not (0 <= left < right <= original.width and 0 <= top < bottom <= original.height):
            raise ValueError("请检查去码蒙版坐标")
    return boxes


def mosaic_mask_margin(boxes, *, illustrious=False):
    span = max(min(right - left, bottom - top) for left, top, right, bottom in boxes)
    grow = max(2, min(6, round(span * .05)))
    if illustrious:
        feather = max(8, min(32, round(span * .16)))
        # Finish compositing before the latent mask boundary can affect the patch.
        return grow, feather, grow + feather + max(12, feather)
    feather = max(3, min(10, round(span * .08)))
    return grow, feather, grow + feather + 2


def mosaic_region_groups(original, regions, *, illustrious=False):
    boxes = mosaic_region_boxes(original, regions)
    _, _, margin = mosaic_mask_margin(boxes, illustrious=illustrious)
    parents = list(range(len(boxes)))

    def root(index):
        while parents[index] != index:
            parents[index] = parents[parents[index]]
            index = parents[index]
        return index

    ordered = sorted(range(len(boxes)), key=lambda index: tuple(boxes[index]))
    for position, index in enumerate(ordered):
        left, top, right, bottom = boxes[index]
        for other in ordered[position + 1:]:
            x, y, r, b = boxes[other]
            if x > right + 2 * margin:
                break
            if y <= bottom + 2 * margin and b >= top - 2 * margin:
                parents[root(other)] = root(index)
    grouped = {}
    for index in ordered:
        grouped.setdefault(root(index), []).append(regions[index])
    return list(grouped.values())


def mosaic_redraw_area(original, regions, protected, preserve_edges=False, allow_empty=False, *, illustrious=False, strict_mask=False):
    from scipy import ndimage

    boxes = mosaic_region_boxes(original, regions)

    left = min(box[0] for box in boxes)
    top = min(box[1] for box in boxes)
    right = max(box[2] for box in boxes)
    bottom = max(box[3] for box in boxes)
    grow, feather, expansion = mosaic_mask_margin(boxes, illustrious=illustrious)
    padding = expansion + max(48, round(max(right - left, bottom - top) * .25))
    bounds = (max(0, left - padding), max(0, top - padding),
              min(original.width, right + padding), min(original.height, bottom + padding))
    crop = original.crop(bounds)
    alpha = np.asarray(crop.getchannel("A"))
    editable = alpha > 0
    user_mask = np.zeros(alpha.shape, dtype=bool)
    x0, y0, x1, y1 = bounds
    for left, top, right, bottom in boxes:
        user_mask[top - y0:bottom - y0, left - x0:right - x0] = True
    for left, top, right, bottom in protected:
        left, top = max(left, x0), max(top, y0)
        right, bottom = min(right, x1), min(bottom, y1)
        if left < right and top < bottom:
            editable[top - y0:bottom - y0, left - x0:right - x0] = False

    core = user_mask & editable
    if not core.any():
        if allow_empty:
            return None
        raise ValueError("去码蒙版没有覆盖可编辑像素")
    if strict_mask:
        # Feather inward so neither sampling nor compositing crosses the user's boxes.
        inward = np.clip(ndimage.distance_transform_edt(core) / 2, 0, 1)
        blend = inward * inward * (3 - 2 * inward)
        samples = np.zeros_like(core)
        return bounds, crop, core, Image.fromarray(np.rint(blend * 255).astype(np.uint8)), samples
    distance = ndimage.distance_transform_edt(~core)
    generation = editable & (distance <= expansion)
    blend = np.clip(1 - (distance - grow) / feather, 0, 1)
    blend = blend * blend * (3 - 2 * blend)
    if preserve_edges and ((distance > grow) & (distance < grow + feather) & editable).any():
        rgb = ndimage.gaussian_filter(np.asarray(crop.convert("RGB"), dtype=np.float32), (.8, .8, 0))
        strength = np.hypot(ndimage.sobel(rgb, axis=0), ndimage.sobel(rgb, axis=1)).max(axis=2) / 8
        edges = np.clip((strength - 4) / 14, 0, 1)
        edges = ndimage.gaussian_filter(ndimage.maximum_filter(edges, size=3), .8)
        ramp = np.clip((distance - grow) / feather, 0, 1)
        # Keep clean contours in the transition band, with a smooth return to the original blend.
        blend *= 1 - .7 * edges * (4 * ramp * (1 - ramp)) ** 2
    blend[~editable] = 0
    # Sample intact, nearly opaque pixels within the generated border.
    samples = generation & (alpha >= 224) & (distance >= grow + feather) & (distance <= expansion)
    return bounds, crop, generation, Image.fromarray(np.rint(blend * 255).astype(np.uint8)), samples


def benchmark_storage_paths(root, argv):
    def option(name):
        for index, argument in enumerate(argv[1:], 1):
            if argument == name:
                return Path(argv[index + 1])
            if argument.startswith(name + "="):
                return Path(argument.split("=", 1)[1])
        return None

    # Relative overrides resolve from the server's current directory, which is not part of system_stats.
    base = option("--base-directory") or root / "ComfyUI"
    temp = option("--temp-directory")
    output = option("--output-directory")
    if any(value is not None and not value.is_absolute() for value in (base, temp, output)):
        raise ValueError("运行重绘测试时，ComfyUI 的 base、temp 和 output 自定义目录须使用绝对路径")
    return (temp / "temp" if temp else base / "temp").resolve(), (output or base / "output").resolve()


def remove_benchmark_directory(parent, subfolder):
    path = parent / subfolder
    if path.resolve().parent != parent:
        raise ValueError(f"无法安全清理测试临时目录：{path}")
    try:
        shutil.rmtree(path)
    except FileNotFoundError:
        pass


async def remove_benchmark_prompt(session, prompt_id):
    async def delete(route):
        async with session.post(BASE + route, json={"delete": [prompt_id]}, allow_redirects=False) as response:
            response.raise_for_status()

    # A transport failure can leave the submitted prompt in flight. Wait for its last write.
    await delete("/queue")
    while any(item[1] == prompt_id for item in (await request(session, "GET", "/queue"))["queue_running"]):
        await asyncio.sleep(1)
    await delete("/history")


@asynccontextmanager
async def benchmark_redraw_storage(session, root, argv, enabled):
    if not enabled:
        yield None, None
        return
    temp, output = benchmark_storage_paths(root, argv)
    subfolder = "llmchat-benchmark-" + uuid.uuid4().hex
    prompt_ids = []
    try:
        yield subfolder, prompt_ids
    finally:
        try:
            for prompt_id in prompt_ids:
                await remove_benchmark_prompt(session, prompt_id)
        finally:
            try:
                remove_benchmark_directory(temp, subfolder)
            finally:
                remove_benchmark_directory(output, subfolder)


def match_mosaic_colors(crop, restored, generation, samples):
    from scipy import ndimage

    original_rgb = np.asarray(crop.convert("RGB"))
    matched = np.array(restored)
    groups, _ = ndimage.label(generation)
    for label, region in enumerate(ndimage.find_objects(groups), 1):
        in_region = groups[region] == label
        sample = samples[region] & in_region
        if np.count_nonzero(sample) < 32:
            continue
        generated = matched[region]
        difference = original_rgb[region][sample].astype(np.int16) - generated[sample]
        bias = np.median(difference, axis=0)
        variation = np.median(np.abs(difference - bias), axis=0)
        # Inconsistent differences likely describe changed details rather than a color cast.
        reliability = np.clip((24 - variation) / 18, 0, 1)
        correction = np.rint(np.clip(bias, -24, 24) * reliability).astype(np.int16)
        if correction.any():
            generated[in_region] = np.clip(generated[in_region].astype(np.int16) + correction, 0, 255)
    return Image.fromarray(matched)


def edit_mosaic_size(crop_size):
    longest = max(crop_size)
    scale = min(768, max(512, longest)) / longest
    return tuple(max(16, round(side * scale / 16) * 16) for side in crop_size)


MOSAIC_WORKFLOW_KEYS = {"2511": "aligned-edit-regions-v2", "2511-lightning": "aligned-edit-lightning-regions-v2",
                        "turbo": "expanded-regions-v2",
                        "diffusion-cream": "diffusion-cream-regions-v2", "illustrious": "illustrious-regions-v4"}
ILLUSTRIOUS_CONTOUR_WORKFLOW_KEY = "illustrious-contours-v9"
EDIT_LIGHTNING_LORA = "Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors"

ILLUSTRIOUS_WEIGHTS = ("checkpoints/Illustrious-XL-v2.0.safetensors",
                       "controlnet/controlnet-union-sdxl-1.0.safetensors")
SDXL_REFERENCE_WEIGHTS = ("clip_vision/CLIP-ViT-H-14-laion2B-s32B-b79K.safetensors",
                          "ipadapter/ip-adapter-plus_sdxl_vit-h.safetensors")


def validate_mosaic_weights(directory, profile):
    if profile["kind"] == "illustrious":
        models = Path(directory) / "ComfyUI/models"
        weights = ILLUSTRIOUS_WEIGHTS + SDXL_REFERENCE_WEIGHTS if profile.get("referenceImage") else ILLUSTRIOUS_WEIGHTS
        missing = [name for name in weights if not (models / name).is_file()]
        if missing:
            raise ValueError("缺少本地权重：" + "、".join(missing))


def diffusion_mosaic_size(crop_size, illustrious):
    longest = max(crop_size)
    scale = (min(1024, max(768, longest)) if illustrious else 1152) / longest
    return tuple(max(64, round(side * scale / 8) * 8) for side in crop_size)


def mosaic_contour_blur(crop, mask, size):
    from scipy import ndimage, signal

    pixels = np.asarray(crop.convert("RGB").resize(size, Image.Resampling.LANCZOS), dtype=np.float32)
    editable = np.asarray(mask.resize(size, Image.Resampling.NEAREST)) > 0
    widths = []
    for axis in (1, 0):
        difference = np.abs(np.diff(pixels, axis=axis)).mean(axis=2)
        pairs = np.diff(editable.astype(np.int8), axis=axis) == 0
        pairs &= np.take(editable, range(editable.shape[axis] - 1), axis=axis)
        across = 1 - axis
        edges = (difference * pairs).sum(axis=across) / np.maximum(pairs.sum(axis=across), 1)
        edges = ndimage.gaussian_filter1d(edges, .8)
        positive = edges[edges > 0]
        prominence = max(1.0, float(np.percentile(positive, 90)) * .25) if positive.size else 1.0
        peaks, _ = signal.find_peaks(edges, prominence=prominence, distance=2)
        gaps = np.diff(peaks)
        if len(gaps) < 2:
            widths.append(None)
            continue
        width = float(np.median(gaps))
        regular = np.abs(gaps - width) <= max(2, width * .2)
        widths.append(round(float(np.median(gaps[regular])), 2) if regular.mean() >= .6 else None)
    measured = [width for width in widths if width is not None]
    if not measured:
        raise ValueError("无法从蒙版内测得重复的马赛克格宽，请检查蒙版是否覆盖足够的马赛克格")
    # An odd kernel slightly larger than one measured cell, in sampling-resolution pixels.
    kernel = int(np.ceil(max(measured) * 1.2)) | 1
    return {"cellWidthX": widths[0], "cellWidthY": widths[1], "blurKernel": max(3, kernel),
            "width": size[0], "height": size[1]}


def diffusion_cream_workflow(source_name, reference_name, mask_name, steps, seed, crop_size, guide_mask_name, kind="diffusion-cream"):
    # DiffusionCreamPy Mosaic-CNet++, using the game workbench's existing crop and final blend.
    illustrious = kind == "illustrious"
    width, height = diffusion_mosaic_size(crop_size, illustrious)

    def node(kind, **inputs):
        return {"class_type": kind, "inputs": inputs}

    graph = {
        "4": node("LoadImage", image=source_name),
        "17": node("LoadImage", image=mask_name),
        "18": node("ImageToMask", image=["17", 0], channel="red"),
        "5": node("ImageAndMaskResizeNode", image=["4", 0], mask=["18", 0], width=width, height=height,
                  resize_method="lanczos", crop="disabled", mask_blur_radius=0),
        "30": node("CheckpointLoaderSimple", ckpt_name="animagine-xl-4.0-opt.safetensors"),
        "6": node("CLIPTextEncode", clip=["30", 1],
                  text="Anime game illustration, continuous linework, coherent proportions and shading, fine local texture"),
        "7": node("CLIPTextEncode", clip=["30", 1],
                  text="mosaic artifacts, flat color fills, distorted proportions, broken outlines, duplicated forms"),
        "43": node("LoadImage", image=guide_mask_name),
        "44": node("ImageScale", image=["43", 0], width=width, height=height, upscale_method="nearest-exact", crop="disabled"),
        "45": node("ImageToMask", image=["44", 0], channel="red"),
        "32": node("ACN_ControlNet++InputNode", image=["41" if illustrious else "31", 0], control_type="tile"),
        "33": node("ACN_ControlNet++LoaderAdvanced", plus_input=["32", 0], name="controlnet-union-sdxl-1.0.safetensors"),
        "34": node("InpaintModelConditioning", positive=["6", 0], negative=["7", 0], vae=["30", 2],
                   pixels=["41", 0], mask=["5", 1], noise_mask=True),
        "35": node("ACN_AdvancedControlNetApply_v2", positive=["34", 0], negative=["34", 1], control_net=["33", 0],
                   image=["33", 1], strength=0.74, start_percent=0.0, end_percent=0.8),
        "13": node("KSampler", model=["30", 0], seed=seed, steps=steps, cfg=7, sampler_name="euler", scheduler="beta",
                   positive=["35", 0], negative=["35", 1], latent_image=["34", 2], denoise=0.78),
        "36": node("VAEDecode", samples=["13", 0], vae=["30", 2]),
        "14": node("INPAINT_ColorMatch", target=["36", 0], reference=["5", 0], exclude_mask=["5", 1], strength=1.0),
        "15": node("PreviewImage", images=["14", 0]),
    }
    if illustrious:
        graph["30"]["inputs"]["ckpt_name"] = "Illustrious-XL-v2.0.safetensors"
        graph["6"]["inputs"]["text"] = (
            "anime illustration, crisp ink outlines, coherent silhouettes, continuous linework, consistent line weight and "
            "shading, same hues and materials, highlights following the original lighting, smooth surface, preserve occlusion")
        graph["7"]["inputs"]["text"] = (
            "pixelation, checkerboard, grid lines, broken outlines, unrelated objects, smeared colors, blocky edges")
        # Carry the coarse silhouette and palette into sampling, with Tile limited to earlier timesteps.
        graph["41"] = node("INPAINT_MaskedBlur", image=["5", 0], mask=["45", 0], blur=47, falloff=9)
        graph["35"]["inputs"].update(strength=0.65, end_percent=0.52)
        graph["13"]["inputs"].update(steps=22, cfg=5, scheduler="karras", denoise=0.67)
        graph["14"]["inputs"]["exclude_mask"] = ["45", 0]
    else:
        guide_blur = max(31, min(97, round(min(width, height) * .073)))
        graph["41"] = node("INPAINT_MaskedBlur", image=["5", 0], mask=["45", 0], blur=guide_blur, falloff=0)
        graph["31"] = node("TilePreprocessor", image=["41", 0], pyrUp_iters=3, resolution=512)
    if reference_name:
        graph["16"] = node("LoadImage", image=reference_name)
        graph["37"] = node("CLIPVisionLoader", clip_name="CLIP-ViT-H-14-laion2B-s32B-b79K.safetensors")
        graph["38"] = node("IPAdapterModelLoader", ipadapter_file="ip-adapter-plus_sdxl_vit-h.safetensors")
        graph["39"] = node("IPAdapterEncoder", ipadapter=["38", 0], image=["16", 0], clip_vision=["37", 0], weight=1.0)
        graph["40"] = node("IPAdapterEmbeds", model=["30", 0], ipadapter=["38", 0], pos_embed=["39", 0],
                           neg_embed=["39", 1], attn_mask=["5", 1], weight=0.35, weight_type="style transfer",
                           start_at=0.4, end_at=0.85, embeds_scaling="V only")
        graph["13"]["inputs"]["model"] = ["40", 0]
    return graph


def add_illustrious_edge_refinement(graph):
    def node(kind, **inputs):
        return {"class_type": kind, "inputs": inputs}

    first_image = graph["15"]["inputs"]["images"]
    sampler = graph["13"]["inputs"]
    graph.update({
        "51": node("CLIPTextEncode", clip=["30", 1],
                   text="preserve the input illustration's existing silhouettes, positions, occlusion, hues and materials, "
                        "continuous ink lines matching the surrounding line weight, crisp ink outlines and hard-edged highlights"),
        "52": node("CLIPTextEncode", clip=["30", 1],
                   text="soft focus, blurred contours, airbrushed shading, pixel grid, new forms, changed silhouettes"),
        "53": node("INPAINT_MaskedFill", image=["5", 0], mask=["45", 0], fill="neutral", falloff=0),
        "54": node("InvertMask", mask=["45", 0]),
        "55": node("ACN_ControlNet++InputNode", image=["53", 0], control_type="tile"),
        "56": node("ACN_ControlNet++LoaderAdvanced", plus_input=["55", 0], name=graph["33"]["inputs"]["name"]),
        "57": node("InpaintModelConditioning", positive=["51", 0], negative=["52", 0], vae=["30", 2],
                   pixels=["36", 0], mask=["5", 1], noise_mask=True),
        "58": node("ACN_AdvancedControlNetApply_v2", positive=["57", 0], negative=["57", 1], control_net=["56", 0],
                   image=["56", 1], mask_optional=["54", 0], strength=0.45, start_percent=0.0, end_percent=1.0),
        "59": node("KSampler", **{**sampler, "steps": 12, "denoise": 0.50,
                                  "positive": ["58", 0], "negative": ["58", 1], "latent_image": ["57", 2]}),
        "60": node("VAEDecode", samples=["59", 0], vae=["30", 2]),
        "61": node("PreviewImage", images=first_image),
    })
    graph["61"]["_meta"] = {"title": "轮廓底图"}
    graph["59"]["_meta"] = {"title": "边缘重绘"}
    graph["15"]["inputs"]["images"] = ["60", 0]


def mosaic_target_prompt(profile):
    return " Repair only inside the mask. Follow existing contours and occlusion. Keep pixels outside the mask unchanged."


def mosaic_workflow(source_name, reference_name, mask_name, steps, profile, crop_size=None, guide_mask_name=None, contour_blur=None):
    target = mosaic_target_prompt(profile) if mask_name is not None and profile["kind"] != "illustrious" else ""
    target_negative = "mosaic artifacts, flat color fills, broken outlines, distorted proportions, duplicated forms"
    if profile["kind"] in ("diffusion-cream", "illustrious"):
        graph = diffusion_cream_workflow(source_name, reference_name, mask_name, steps,
                                        profile.get("seed", 1), crop_size, guide_mask_name, profile["kind"])
        if profile["kind"] == "illustrious" and profile.get("preserveContours"):
            # Keep visible contours in the guide and retain Tile through the low-noise steps.
            if contour_blur is None:
                raise ValueError("轮廓重绘需要先测量当前裁剪的马赛克格宽")
            graph["41"]["inputs"].update(blur=contour_blur, falloff=3)
            graph["35"]["inputs"].update(strength=0.65, end_percent=1.0)
            graph["13"]["inputs"].update(denoise=0.45)
            graph["6"]["inputs"]["text"] = (
                "anime illustration, preserve existing silhouettes, positions and occlusion boundaries, "
                "continuous ink outlines matching surrounding line weight, same hues and materials, "
                "hard-edged highlights following the original lighting")
        if target:
            graph["6"]["inputs"]["text"] += target
        return graph
    local_edit = profile["kind"] in ("2511", "2511-lightning") and mask_name is not None
    prompt = ("Remove the mosaic or pixelation within the masked area of image 1 and reconstruct continuous linework and shading. "
              "Preserve the pose, composition, outline, palette and the existing illustration style. "
              "Match the colors, shading and brightness immediately around the repaired area in image 1. "
              "Keep everything outside the mask unchanged.")
    if mask_name is None:
        prompt = prompt.replace("within the masked area of image 1", "in image 1").replace(
            "outside the mask", "away from the pixelation")
    if local_edit:
        prompt += (" Follow the visible contours into the mask. Preserve the target's silhouette, proportions, "
                   "placement, and occlusion boundaries. For human figures, keep anatomy and connected body parts coherent. "
                   "Rebuild fine contours, texture, and shading transitions.")
    if reference_name:
        prompt += (" Use image 2 only as a guide to linework and rendering style. "
                   "Use image 1 for all proportions, placement and local colors." if local_edit
                   else " Use image 2 for style and retain the local colors of image 1.")
    graph = workflow(source_name, reference_name, "", steps, None, profile, edit_prompt=prompt + target)
    if target and profile["kind"] == "turbo":
        graph["5"]["inputs"]["negative_prompt"] = target_negative
    if mask_name is not None:
        sampler = graph["13"]["inputs"]
        graph["17"] = {"class_type": "LoadImage", "inputs": {"image": mask_name}}
        graph["18"] = {"class_type": "ImageToMask", "inputs": {"image": ["17", 0], "channel": "red"}}
        graph["19"] = {"class_type": "SetLatentNoiseMask", "inputs": {"samples": sampler["latent_image"], "mask": ["18", 0]}}
        sampler["latent_image"] = ["19", 0]
    if local_edit:
        width, height = edit_mosaic_size(crop_size)
        scale = {"width": width, "height": height, "crop": "disabled"}
        graph["5"] = {"class_type": "ImageScale", "inputs": {
            **scale, "image": ["4", 0], "upscale_method": "lanczos"}}
        graph["26"] = {"class_type": "ImageScale", "inputs": {
            **scale, "image": ["17", 0], "upscale_method": "nearest-exact"}}
        graph["18"]["inputs"]["image"] = ["26", 0]
        graph["7"]["inputs"]["prompt"] = "Flat color fill, missing texture, broken outlines, distorted proportions, duplicated forms."
        if target:
            graph["7"]["inputs"]["prompt"] += " " + target_negative + "."
        # Reuse the aligned target latent. The style image stays in the vision encoder.
        for encoder, conditioner, ref in (("6", "8", "27"), ("7", "9", "28")):
            del graph[encoder]["inputs"]["vae"]
            graph[ref] = {"class_type": "ReferenceLatent", "inputs": {
                "conditioning": [encoder, 0], "latent": ["12", 0]}}
            graph[conditioner]["inputs"]["conditioning"] = [ref, 0]
    if profile["kind"] == "2511-lightning":
        # CFG=1 uses only the positive prediction. Avoid a second image/text encoding.
        graph["13"]["inputs"]["negative"] = graph["13"]["inputs"]["positive"]
        for key in ("7", "9", "28"):
            graph.pop(key, None)
    return graph


def mosaic_reference_input(reference, original, bounds, kind):
    with Image.open(io.BytesIO(base64.b64decode(reference, validate=True))) as image:
        if kind in ("diffusion-cream", "illustrious"):
            reference_image = image.convert("RGB")
            reference_image.thumbnail((640, 640), Image.Resampling.LANCZOS)
            # Reuse the ComfyUI image and vision-encoder cache for later images in the group.
            digest = hashlib.sha256(png(reference_image)).hexdigest()
            return reference_image, f"llmchat-style-{digest}.png"
        ref_bounds = tuple(round(value * (image.width / original.width if index % 2 == 0 else image.height / original.height))
                           for index, value in enumerate(bounds))
        return image.crop(ref_bounds).convert("RGB"), None


def mosaic_core_mask(blend, threshold=255):
    return blend.point([0] * threshold + [255] * (256 - threshold))


def mosaic_redraw_areas(original, regions, profile):
    areas = []
    illustrious = profile["kind"] == "illustrious"
    for group in mosaic_region_groups(original, regions, illustrious=illustrious):
        area = mosaic_redraw_area(original, group, profile.get("keep", []),
                                  preserve_edges=illustrious or profile["kind"] == "diffusion-cream",
                                  allow_empty=True, illustrious=illustrious, strict_mask=illustrious and bool(profile.get("preserveContours")))
        if area is not None:
            areas.append(area)
    if not areas:
        raise ValueError("去码蒙版没有覆盖可编辑像素")
    return areas


def remap_mosaic_nodes(graph, ids):
    result = {}
    for key, node in graph.items():
        inputs = {name: [ids[value[0]], value[1]]
                  if isinstance(value, list) and len(value) == 2 and isinstance(value[0], str) and value[0] in ids
                  else value for name, value in node["inputs"].items()}
        result[ids[key]] = {**node, "inputs": inputs}
    return result


async def mosaic_region_graphs(original, areas, profile, steps, upload, indices=None):
    source_name = await upload(original, workflow_input_name(profile.get("name", "")))
    graph = {"original": {"class_type": "LoadImage", "inputs": {"image": source_name},
                           "_meta": {"title": "目标原图"}}}
    outputs = []
    illustrious = profile["kind"] == "illustrious"
    reference = profile.get("referenceImage")
    numbers = range(len(areas)) if indices is None else indices
    for index, (bounds, crop, generation, blend, _) in zip(numbers, areas):
        if illustrious:
            # Apply the full sampling mask in the core and taper through the blend and overscan.
            noise_mask = np.where(generation, np.rint(51 + np.asarray(blend) * .8), 0).astype(np.uint8)
        else:
            noise_mask = generation.astype(np.uint8) * 255
        mask_name = await upload(Image.fromarray(noise_mask).convert("RGB"))
        guide_name = None
        guide = None
        if illustrious or profile["kind"] == "diffusion-cream":
            guide = mosaic_core_mask(blend, 128 if illustrious else 255)
            guide_name = await upload(guide)
        reference_name = await upload(*mosaic_reference_input(reference, original, bounds, profile["kind"])) if reference else None
        contour_blur = None
        if illustrious and profile.get("preserveContours"):
            measured = mosaic_contour_blur(crop, Image.fromarray(generation.astype(np.uint8) * 255),
                                           diffusion_mosaic_size(crop.size, True))
            contour_blur = measured["blurKernel"]
            mosaic_redraw_diagnostic("contour_grid_measurement", region=index + 1, seed=profile.get("seed", 1), **measured)
            widths = " / ".join(f"{axis} {measured[key]:g}" for axis, key in
                                (("横", "cellWidthX"), ("纵", "cellWidthY")) if measured[key] is not None)
            emit("status", f"区域 {index + 1} · 放大后格宽 {widths} 像素 · 模糊核 {contour_blur}")
        local = mosaic_workflow(source_name, reference_name, mask_name, steps, profile, crop.size, guide_name, contour_blur)
        if illustrious and guide.getextrema() == (255, 255):
            # There are no original pixels for color matching when the guide covers the entire crop.
            del local["14"]
            local["15"]["inputs"]["images"] = ["36", 0]
        if illustrious and profile.get("preserveContours"):
            add_illustrious_edge_refinement(local)
        left, top, _, _ = bounds
        local["4"] = {"class_type": "ImageCrop", "inputs": {
            "image": ["original", 0], "width": crop.width, "height": crop.height, "x": left, "y": top}}
        prefix = f"region_{index}_"
        local["4"]["_meta"] = {"title": f"区域 {index + 1} · 原图裁剪"}
        local["17"]["_meta"] = {"title": f"区域 {index + 1} · 生成蒙版"}
        graph.update(remap_mosaic_nodes(local, {key: prefix + key for key in local}))
        outputs.append(prefix + "15")
    # One ComfyUI job keeps cancellation and recovery atomic across all local regions.
    graph["15"] = {"class_type": "PreviewImage", "inputs": {
        "images": graph[outputs[0]]["inputs"]["images"]}}
    return graph, outputs


async def prepare_mosaic_workflow(original, data, steps):
    profile = data["profile"]
    if profile["kind"] not in MOSAIC_WORKFLOW_KEYS:
        raise ValueError("请选择可用的去码重绘模型")
    validate_mosaic_weights(data["directory"], profile)
    masked = bool(data["regions"])
    if not masked and profile["kind"] in ("diffusion-cream", "illustrious"):
        raise ValueError("使用动漫局部修复前，请先为当前图片添加蒙版")
    areas = mosaic_redraw_areas(original, data["regions"], profile) if masked else []
    reference = profile.get("referenceImage")
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=120)) as session:
        await ready(session, Path(data["directory"]))
        async def upload(image, filename=None):
            return await upload_image(session, image, "input", filename, "llmchat-mosaic")

        if not masked:
            source_name = await upload(original, workflow_input_name(profile.get("name", "")))
            reference_name = await upload(*mosaic_reference_input(reference, original,
                (0, 0, original.width, original.height), profile["kind"])) if reference else None
            graph = mosaic_workflow(source_name, reference_name, None, steps, profile)
            graph["4"]["_meta"] = {"title": "目标原图"}
            if original.getchannel("A").getextrema() != (255, 255):
                graph["25"] = {"class_type": "JoinImageWithAlpha", "inputs": {
                    "image": graph["15"]["inputs"]["images"], "alpha": ["4", 1]}}
                graph["15"]["inputs"]["images"] = ["25", 0]
            return graph

        graph, outputs = await mosaic_region_graphs(original, areas, profile, steps, upload)
        destination = ["original", 0]
        for index, ((bounds, crop, _, blend, _), output) in enumerate(zip(areas, outputs)):
            left, top, _, _ = bounds
            prefix = f"merge_{index}_"
            graph[prefix + "image"] = {"class_type": "ImageScale", "inputs": {
                "image": graph[output]["inputs"]["images"], "upscale_method": "lanczos",
                "width": crop.width, "height": crop.height, "crop": "disabled"}}
            graph[prefix + "mask"] = {"class_type": "LoadImage", "inputs": {"image": await upload(blend)}}
            graph[prefix + "alpha"] = {"class_type": "ImageToMask", "inputs": {"image": [prefix + "mask", 0], "channel": "red"}}
            graph[prefix + "composite"] = {"class_type": "ImageCompositeMasked", "inputs": {
                "destination": destination, "source": [prefix + "image", 0], "mask": [prefix + "alpha", 0],
                "x": left, "y": top, "resize_source": False}}
            destination = [prefix + "composite", 0]
            del graph[output]
        graph["15"]["inputs"]["images"] = destination
        if original.getchannel("A").getextrema() != (255, 255):
            graph["25"] = {"class_type": "JoinImageWithAlpha", "inputs": {
                "image": graph["15"]["inputs"]["images"], "alpha": ["original", 1]}}
            graph["15"]["inputs"]["images"] = ["25", 0]
        ids = {key: key if key.isdecimal() else str(index + 100) for index, key in enumerate(graph)}
        return remap_mosaic_nodes(graph, ids)


def mosaic_patch_cache_signature(directory, profile, steps):
    if profile.get("benchmark") or "seed" not in profile:
        return None
    kind = profile["kind"]
    root = Path(directory) / "ComfyUI" / "models"
    if kind == "illustrious":
        names = [(name,) for name in ILLUSTRIOUS_WEIGHTS]
    elif kind == "diffusion-cream":
        names = [("checkpoints/animagine-xl-4.0-opt.safetensors",), ("controlnet/controlnet-union-sdxl-1.0.safetensors",)]
    else:
        names = [tuple(f"{folder}/{profile[field]}" for folder in folders)
                 for field, folders in (("model", ("diffusion_models", "unet")), ("clip", ("text_encoders", "clip")), ("vae", ("vae",)))]
        if kind == "2511-lightning":
            names.append(("loras/" + EDIT_LIGHTNING_LORA,))
    if profile.get("referenceImage") and kind in ("illustrious", "diffusion-cream"):
        names.extend((name,) for name in SDXL_REFERENCE_WEIGHTS)
    weights = []
    try:
        for alternatives in names:
            path = next((root / name for name in alternatives if (root / name).is_file()), None)
            if path is None:
                return None
            stat = path.stat()
            weights.append((str(path.resolve()), stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns))
        return json.dumps([MOSAIC_WORKFLOW_KEYS[kind], mosaic_worker_digest(), steps, profile["seed"],
                           bool(profile.get("preserveContours")), mosaic_target_prompt(profile), weights], ensure_ascii=False)
    except OSError:
        return None


@lru_cache(maxsize=1)
def mosaic_worker_digest():
    return hashlib.sha256(Path(__file__).read_bytes()).hexdigest()


def mosaic_patch_cache_path(cache, signature, area, reference):
    _, crop, generation, blend, _ = area
    digest = hashlib.sha256(signature.encode("utf-8"))
    digest.update(str((crop.size, crop.mode)).encode())
    digest.update(crop.tobytes())
    digest.update(generation.tobytes())
    digest.update(blend.tobytes())
    if reference is not None:
        digest.update(str((reference.size, reference.mode)).encode())
        digest.update(reference.tobytes())
    return cache / (digest.hexdigest() + ".patch")


def read_mosaic_patch_cache(path):
    try:
        saved = path.read_bytes()
        raw = saved[32:]
        if hashlib.sha256(raw).digest() != saved[:32]:
            return None
        with Image.open(io.BytesIO(raw)) as image:
            image.verify()
        os.utime(path, None)
        return raw
    except (OSError, ValueError, SyntaxError):
        return None


def write_mosaic_patch_cache(path, raw):
    if len(raw) > (64 << 20):
        return
    temp = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        temp = path.with_suffix("." + uuid.uuid4().hex + ".partial")
        temp.write_bytes(hashlib.sha256(raw).digest() + raw)
        os.replace(temp, path)
    except OSError as error:
        emit("status", f"无法保存局部重绘缓存：{error}")
    finally:
        if temp is not None:
            try:
                temp.unlink(missing_ok=True)
            except OSError as error:
                emit("status", f"无法清理局部重绘缓存临时文件：{error}")


def trim_mosaic_patch_cache(cache):
    try:
        entries = sorted(((path.stat(), path) for path in cache.glob("*.patch")
                          if len(path.stem) == 64 and all(char in "0123456789abcdef" for char in path.stem)),
                         key=lambda item: item[0].st_mtime_ns, reverse=True)
        total = 0
        for index, (stat, path) in enumerate(entries):
            total += stat.st_size
            if index >= 128 or total > (256 << 20):
                path.unlink(missing_ok=True)
    except OSError as error:
        emit("status", f"无法整理局部重绘缓存：{error}")


def text_redraw_cache_paths(directory, profile, steps, translation, crop, draft, protected, transparent, step_reuse=False):
    kind = profile["kind"]
    if kind not in ("2511", "2511-lightning", "turbo") or "seed" not in profile or profile.get("benchmark"):
        return ()
    root = (Path(directory) / "ComfyUI" / "models").resolve()
    names = [(profile.get(field), folders)
             for field, folders in (("model", ("diffusion_models", "unet")), ("clip", ("text_encoders", "clip")), ("vae", ("vae",)))]
    if kind == "2511-lightning":
        names.append((EDIT_LIGHTNING_LORA, ("loras",)))
    weights = []
    try:
        for name, folders in names:
            if not name:
                return ()
            candidates = [(root / folder / name).resolve() for folder in folders]
            path = next((path for path in candidates if path.is_relative_to(root) and path.is_file()), None)
            if path is None:
                return ()
            stat = path.stat()
            weights.append((str(path), stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns))
    except OSError:
        return ()
    # These are the settings that affect the resulting crop.
    previous = {name: profile.get(name) for name in ("kind", "seed", "category", "resolution", "cfg", "denoise")}
    current = {name: value for name, value in previous.items() if name != "seed"}
    pixels = (crop.tobytes(), draft.tobytes(), protected.tobytes())
    cache_dir = Path(directory) / "ComfyUI" / "user" / "llmchat-text-redraw-regions"

    def cache_path(version, config):
        signature = json.dumps([version, config, steps, translation, True, transparent, weights, crop.size], ensure_ascii=False)
        digest = hashlib.sha256(signature.encode("utf-8"))
        for data in pixels:
            digest.update(data)
        return cache_dir / (digest.hexdigest() + ".patch")

    # A neighbouring caption can change the image-level seed without changing this crop.
    reference_area = text_redraw_reference_area(crop, profile, translation, transparent)
    if reference_area != 1.0:
        current["referenceMegapixels"] = reference_area
        standard = cache_path("text-redraw-region-v2", current)
        if step_reuse:
            return standard, cache_path("text-redraw-region-v2", {**current, "easyCache": EASY_CACHE_SETTINGS})
        return (standard,)
    return cache_path("text-redraw-region-v2", current), cache_path("text-redraw-region-v1", previous)


async def repair_mosaic(original, data, steps, workflow_times):
    profile = data["profile"]
    if profile["kind"] not in MOSAIC_WORKFLOW_KEYS:
        raise ValueError("请选择可用的去码重绘模型")
    validate_mosaic_weights(data["directory"], profile)
    preserve_edges = profile["kind"] in ("diffusion-cream", "illustrious")
    areas = mosaic_redraw_areas(original, data["regions"], profile)
    mosaic_redraw_diagnostic("redraw_prepare", model=profile["kind"], regions=len(areas), requestedSteps=steps)
    root = Path(data["directory"])
    cancel_path = data.get("cancelPath")
    await check_mosaic_cancel(None, cancel_path)
    cache = root / "ComfyUI" / "user" / "llmchat-mosaic-regions"
    signature = mosaic_patch_cache_signature(root, profile, steps)
    paths = []
    patches = [None] * len(areas)
    if signature:
        for index, area in enumerate(areas):
            reference = None
            if profile.get("referenceImage"):
                reference, _ = mosaic_reference_input(profile["referenceImage"], original, area[0], profile["kind"])
            path = mosaic_patch_cache_path(cache, signature, area, reference)
            paths.append(path)
            patches[index] = read_mosaic_patch_cache(path)
    missing = [index for index, data in enumerate(patches) if data is None]
    if len(missing) < len(areas):
        emit("status", f"已复用 {len(areas) - len(missing)} 个重绘区域")
    if missing:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=120)) as session:
            gpu_config = data.get("gpuScheduling")
            argv = await ready(session, root, cancel_path, True, gpu_config)
            gpu_endpoint = gpu_config["endpoint"] if gpu_config and gpu_config.get("confirmed") else None
            async with benchmark_redraw_storage(session, root, argv, profile.get("benchmark")) as (subfolder, prompt_ids):
                prompt_id = profile.get("promptId")
                workflow_key = MOSAIC_WORKFLOW_KEYS[profile["kind"]]
                if profile["kind"] == "illustrious" and profile.get("preserveContours"):
                    workflow_key = ILLUSTRIOUS_CONTOUR_WORKFLOW_KEY
                resume_id = str(uuid.uuid5(uuid.NAMESPACE_URL, f"urn:llmchat:mosaic:{workflow_key}:{prompt_id}")) if prompt_id else None
                recovered, history = await recover_image_graph(session, resume_id, "15", "蒙版重绘", workflow_times, cancel_path)
                if recovered is not None:
                    for index in missing:
                        await check_mosaic_cancel(session, cancel_path)
                        patches[index] = await graph_history_image(session, history, f"region_{index}_15", [], allow_missing=True)
                if not signature and any(patches[index] is None for index in missing):
                    patches = [None] * len(areas)
                unfinished = [index for index in missing if patches[index] is None]
                if unfinished:
                    if recovered is not None:
                        workflow_times.clear()
                    async def upload(image, filename=None):
                        return await upload_image(session, image, filename=filename, subfolder=subfolder)

                    graph, outputs = await mosaic_region_graphs(original, [areas[i] for i in unfinished], profile, steps, upload, unfinished)
                    if subfolder:
                        for output, node in list(graph.items()):
                            if node["class_type"] == "PreviewImage":
                                graph[output] = {"class_type": "SaveImage", "inputs": {
                                    "images": node["inputs"]["images"], "filename_prefix": subfolder + "/" + output}}
                    submitted = prompt_ids if prompt_ids is not None else []
                    raw, history = await run_image_graph(session, graph, "15", "蒙版重绘", workflow_times, submitted,
                                                        resume_id=resume_id, old_history=history, cancel_path=cancel_path,
                                                        trace=True, gpu_endpoint=gpu_endpoint)
                    patches[unfinished[0]] = raw
                    if len(unfinished) > 1:
                        for index, output in zip(unfinished[1:], outputs[1:]):
                            await check_mosaic_cancel(session, cancel_path)
                            patches[index] = await graph_history_image(session, history, output, [])
    result = original.copy()
    for index, (raw, (bounds, crop, generation, blend, samples)) in enumerate(zip(patches, areas)):
        with Image.open(io.BytesIO(raw)) as output:
            restored = output.convert("RGB").resize(crop.size, Image.Resampling.LANCZOS)
        if not preserve_edges:
            restored = match_mosaic_colors(crop, restored, generation, samples)
        restored.putalpha(crop.getchannel("A"))
        result.paste(Image.composite(restored, result.crop(bounds), blend), bounds)
        if paths and index in missing:
            write_mosaic_patch_cache(paths[index], raw)
    if paths and missing:
        trim_mosaic_patch_cache(cache)
    return result


def ink_components(crop, min_shape_iou=0.):
    from scipy import ndimage
    from PIL import ImageDraw
    alpha = np.asarray(crop)[:, :, 3]
    components, _ = ndimage.label(alpha > 40, np.ones((3, 3)))
    protected = np.zeros(alpha.shape, dtype=bool)
    t = np.linspace(0, np.pi * 2, 120)
    x = 16 * np.sin(t) ** 3
    y = -(13*np.cos(t)-5*np.cos(2*t)-2*np.cos(3*t)-np.cos(4*t))
    def shapes(strokes, weight):
        points = np.concatenate(strokes)
        for angle in range(0, 360, 10):
            rad = np.deg2rad(angle)
            rotated = points @ np.array([[np.cos(rad),np.sin(rad)],[-np.sin(rad),np.cos(rad)]])
            normalized = 3 + 25 * (rotated-rotated.min(axis=0)) / np.ptp(rotated,axis=0)
            template = Image.new("L",(32,32))
            draw = ImageDraw.Draw(template)
            start=0
            for stroke in strokes:
                end=start+len(stroke)
                draw.line([tuple(p) for p in normalized[start:end]],fill=255,width=weight)
                start=end
            yield np.asarray(template)>0

    heart = np.column_stack((x,y))
    hearts = list(shapes([np.vstack((heart,heart[0]))], 5))
    arrows = list(shapes([np.array([[0,4],[18,4]]),np.array([[0,10],[18,10]]),
                          np.array([[12,0],[22,7],[12,14]])],5))
    for label, bounds in enumerate(ndimage.find_objects(components), 1):
        if bounds is None:
            continue
        item = components[bounds] == label
        h,w = item.shape
        if min(h,w) < 6 or not 0.48 < w/h < 2:
            continue
        holes = ndimage.binary_fill_holes(item) & ~item
        count = ndimage.label(holes)[1]
        area = np.count_nonzero(item)
        if count == 1 and holes.sum() >= area * .4:
            templates, threshold = hearts, .40
        elif not count and min(h,w) >= 11 and .78 <= w/h <= 1.28 and .32 <= area/(w*h) <= .55:
            templates, threshold = arrows, .42
        else:
            continue
        fitted = np.zeros((32,32),dtype=bool)
        fitted[1:31,1:31] = np.asarray(Image.fromarray(item).resize((30,30),Image.Resampling.NEAREST))
        score = max(np.count_nonzero(fitted & template)/np.count_nonzero(fitted | template) for template in templates)
        if score >= max(threshold, min_shape_iou):
            protected[bounds] = True
    return ndimage.binary_dilation(protected, iterations=2)


def lettering_orientation(axis, writing_mode):
    if writing_mode not in {"auto", "horizontal", "horizontal-reverse", "vertical", "vertical-reverse"}:
        raise ValueError("未知的字形方向")
    # The line angle alone cannot identify writing mode. Use vertical type only near upright by default.
    near_upright = abs(axis[0]) <= np.sin(np.deg2rad(15))
    vertical = writing_mode.startswith("vertical") or (writing_mode == "auto" and near_upright)
    if axis[1] < 0 and (vertical or abs(axis[0]) < 1e-6):
        axis = -axis
    angle = np.degrees(np.arctan2(axis[1], axis[0]))
    rotation = 90 - angle if vertical else -angle
    if writing_mode.endswith("-reverse"):
        rotation += 180
    return vertical, rotation


@lru_cache(maxsize=16)
def font_glyph_probe(path):
    from PIL import ImageFont

    font = ImageFont.truetype(path, 32)
    mask = font.getmask("\U0010ffff")
    return font, (mask.size, bytes(mask))


@lru_cache(maxsize=4096)
def font_has_glyph(path, char):
    font, missing = font_glyph_probe(path)
    mask = font.getmask(char)
    return (mask.size, bytes(mask)) != missing


def font_for_lettering(path, text):
    chars = {char for char in text if not char.isspace()}
    missing = sum(not font_has_glyph(path, char) for char in chars)
    if not missing:
        return path
    fonts = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
    best = path
    for name in ("msyh.ttc", "simhei.ttf", "seguisym.ttf", "msgothic.ttc"):
        candidate = str(fonts / name)
        if candidate == path or not Path(candidate).is_file():
            continue
        unsupported = sum(not font_has_glyph(candidate, char) for char in chars)
        if unsupported < missing:
            best, missing = candidate, unsupported
            if not missing:
                break
    return best


class InsufficientInk(ValueError):
    pass


def nearby_opaque_ink(original, box, occupied):
    from scipy import ndimage

    x, y, right, bottom = box
    width, height = right-x, bottom-y
    dx = min(80, max(12, round(max(height*1.4, width*.65))))
    dy = min(45, max(8, round(height*1.45)))
    l, t = max(0,x-dx), max(0,y-dy)
    r, b = min(original.width,right+dx), min(original.height,bottom+dy)
    pixels = np.asarray(original.crop((l,t,r,b)))
    if pixels[:,:,3].min() < 255:
        return None
    rgb = pixels[:,:,:3].astype(np.int16)
    background = np.median(rgb[y-t:bottom-t,x-l:right-l].reshape(-1,3), axis=0)
    delta = rgb-background

    def find_line(mask, max_component_height):
        labels, count = ndimage.label(mask)
        keep = np.zeros(count+1,dtype=bool)
        for label, bounds in enumerate(ndimage.find_objects(labels), 1):
            if bounds is None:
                continue
            yy, xx = bounds
            w, h = xx.stop-xx.start, yy.stop-yy.start
            if h > max_component_height or (w > max(12,height*2.2) and w > h*4):
                continue
            keep[label] = np.count_nonzero(labels[bounds]==label) >= 3
        ink = keep[labels]
        joined, _ = ndimage.label(ndimage.maximum_filter(ink, size=(1, round(max(3,height*.6))|1)))
        candidates = []
        for label,bounds in enumerate(ndimage.find_objects(joined),1):
            if bounds is None:
                continue
            yy, xx = bounds
            ys, xs = np.where(ink[bounds] & (joined[bounds]==label))
            if not len(xs):
                continue
            left, top = l+xx.start+int(xs.min()), t+yy.start+int(ys.min())
            end, low = l+xx.start+int(xs.max())+1, t+yy.start+int(ys.max())+1
            w, h = end-left, low-top
            if not max(5,height*.35) <= h <= height*1.45 or not max(10,width*.19) <= w <= width*1.55 or len(xs) < w*h*.09:
                continue
            horizontal_gap, vertical_gap = max(0,left-right,x-end), max(0,top-bottom,y-low)
            if horizontal_gap > dx*.65 or vertical_gap > height*.75:
                continue
            distance = np.hypot((left+end-x-right)/(2*max(width,35)), (top+low-y-bottom)/(2*height))
            score = distance + horizontal_gap/dx + vertical_gap/dy + abs(np.log(w/width))*.24
            candidate = (max(0,left-2),max(0,top-2),min(original.width,end+2),min(original.height,low+2))
            candidates.append((score,candidate))
        candidates.sort()
        if not candidates or candidates[0][0] > 1.55 or (len(candidates)>1 and candidates[1][0]-candidates[0][0] < .10):
            return None
        return candidates[0][1]

    mask = np.max(np.abs(delta),axis=2)>35
    # Reserve competing labels of the same scale. A long line's OCR box can be much wider than its text.
    for left,top,end,low in occupied:
        if end-left > width*1.6:
            continue
        a,c,d,e = max(0,left-l),max(0,top-t),min(r-l,end-l),min(b-t,low-t)
        if a<d and c<e:
            mask[c:e,a:d] = False
    found = find_line(mask,max(5,height*1.5))
    if found:
        return found
    # Separate dark text from a nearby colored label when both were included in one wide OCR box.
    return find_line((delta.min(axis=2)<-35) & (delta.max(axis=2)<-18),max(5,height*1.12))



def transparent_box_cuts_ink(alpha, box):
    left, top, right, bottom = box
    if not np.any(alpha[top:bottom, left:right] <= 16):
        return False
    height, width = alpha.shape
    opaque = alpha > 128
    edges = (
        opaque[top:bottom, left - 1] & opaque[top:bottom, left] if left else (),
        opaque[top:bottom, right - 1] & opaque[top:bottom, right] if right < width else (),
        opaque[top - 1, left:right] & opaque[top, left:right] if top else (),
        opaque[bottom - 1, left:right] & opaque[bottom, left:right] if bottom < height else (),
    )
    # Ignore scattered antialiasing pixels. A continuous stroke crossing the box
    # indicates that replacing the rectangle would cut visible artwork.
    minimum_run = 6
    for edge in edges:
        if len(edge) >= minimum_run and np.any(np.convolve(edge, np.ones(minimum_run, dtype=np.uint8), "valid") == minimum_run):
            return True
    return False


def transparent_box_needs_local_layout(alpha, box):
    left, top, right, bottom = box
    coverage = alpha[top:bottom, left:right]
    # The transparent model path replaces the whole patch with a glyph layer.
    # A continuous semitransparent backing must stay on the original image.
    return (128 <= coverage.min() < 255) or transparent_box_cuts_ink(alpha, box)


def line_bands(mask, minimum):
    edges = np.flatnonzero(np.diff(np.r_[False, mask.sum(axis=1) >= minimum, False]))
    return list(zip(edges[::2], edges[1::2]))


def outlined_translation(text, size, height, font_path, protected=None, *, centered=False, outline="#252035", fill="white",
                         scale=1, compact=False, accents=()):
    from PIL import ImageDraw, ImageFont
    font_path = font_for_lettering(font_path, text)
    width, available = (dimension * scale for dimension in size)
    minimum = 8 if compact else 10
    for font_size in range(min(48, max(10, height)), minimum - 1, -1):
        font = ImageFont.truetype(font_path, font_size * scale)
        outline_width = max(1, round(font_size * scale / 10))
        # The original ink is already small. Prefer retaining its legibility without a thick outline.
        for stroke in (outline_width, 0) if compact else (outline_width,):
            layer = Image.new("RGBA", (width, available))
            draw = ImageDraw.Draw(layer)
            left, top, right, bottom = draw.textbbox((0, 0), text, font=font, stroke_width=stroke)
            if right - left > width or bottom - top > available:
                continue
            x = (width - (right - left)) // 2 - left if centered else -left
            y = (available - bottom - top) // 2
            draw.text((x, y), text, font=font, fill=fill,
                      stroke_width=stroke, stroke_fill=outline)
            for start, end, color in accents:
                draw.text((x + font.getlength(text[:start]), y), text[start:end], font=font, fill=color,
                          stroke_width=stroke, stroke_fill=outline)
            if scale != 1:
                layer = layer.resize(size, Image.Resampling.LANCZOS)
            if protected is None:
                return layer
            ink = np.array(layer.getchannel("A"))
            if not np.any((ink > 32) & protected):
                ink[protected] = 0
                layer.putalpha(Image.fromarray(ink))
                return layer
    raise GameLayoutFitError(f"译文无法以可读字号放入区域（{size[0]} × {size[1]} 像素），请扩大选区或使用较短的译文")


def family_annotation(source, peers, box):
    from collections import Counter
    alpha = source[:, :, 3]
    x, y, right, bottom = box
    bands = line_bands(alpha > 16, 12)

    def caption_in_band(top, end):
        if not 10 <= end - top <= min(88, alpha.shape[0] * .45):
            return None
        source_band = alpha[top:end]
        # An unchanged button in two variants establishes the edge independently of its active color.
        peer_masks = [peer[top:end, :, 3] > 16 for peer in peers]
        most_common, votes = Counter(mask.tobytes() for mask in peer_masks).most_common(1)[0]
        if votes < 2:
            return None
        fixed = np.frombuffer(most_common, dtype=bool).reshape(source_band.shape)
        present = np.flatnonzero(fixed.any(axis=0))
        if not len(present) or (fixed & (source_band > 16)).sum() < fixed.sum() * .90:
            return None
        fence = int(present[-1]) + 1
        ys, xs = np.where(source_band[:, fence:] > 0)
        if len(xs) < 90 or xs.min() > max(16, (end - top) * .65) or right < fence - 8:
            return None
        left, last = fence + int(xs.min()), fence + int(xs.max()) + 1
        if x >= last or last - left < 25:
            return None
        return (left, top, last, end), int(np.ptp(ys)) + 1

    def vertical_overlap(band):
        return max(0, min(bottom, band[1]) - max(y, band[0]))

    primary = max(bands, key=vertical_overlap, default=(0, 0))
    has_primary_band = vertical_overlap(primary) > 0
    if has_primary_band:
        caption = caption_in_band(*primary)
        if caption is not None:
            return caption
    if np.count_nonzero(alpha[y:bottom, x:right] > 48) >= 2:
        return None

    max_gap = min(12, max(4, (bottom - y) // 2))
    candidates = []
    for top, end in bands:
        if ((top, end) == primary and has_primary_band) or max(top - bottom, y - end, 0) > max_gap:
            continue
        caption = caption_in_band(top, end)
        if caption is None:
            continue
        (left, _, last, _), _ = caption
        overlap = min(last, right) - max(left, x)
        if overlap >= .65 * min(last - left, right - x):
            candidates.append(caption)
    return candidates[0] if len(candidates) == 1 else None


def opaque_label(source, box):
    import cv2
    x, y, right, bottom = box
    if bottom - y > 84 or right - x < 25 or np.mean(source[y:bottom, x:right, 3] > 16) < .99:
        return None
    height, width, _ = source.shape
    margin = max(3, min(7, (bottom - y) // 3))
    left, top = max(0, x - margin), max(0, y - margin)
    end_x, end_y = min(width, right + 2), min(height, bottom + margin)
    tile = source[top:end_y, left:end_x]
    rgb = tile[:, :, :3]

    def light_ink(pixels):
        color = pixels[..., :3]
        return (color.min(axis=-1) > 135) & (np.ptp(color, axis=-1) < 70) & (pixels[..., 3] > 128)

    white = light_ink(tile)
    candidates = line_bands(white, 3)
    a, b = max(candidates, key=lambda band: white[max(y - top, band[0]):min(bottom - top, band[1]),
                                                x-left:right-left].sum(), default=(0, 0))
    if not 7 <= b - a <= 60:
        return None
    # A text band cut by the search area can still look tall enough to paint.
    if (a == 0 and top > 0 and np.any(white[0] & light_ink(source[top - 1, left:end_x]))
            or b == len(tile) and end_y < height and np.any(white[-1] & light_ink(source[end_y, left:end_x]))):
        return None
    inset = white[a:b]
    columns = np.flatnonzero(inset.any(axis=0))
    if not len(columns) or inset.sum() < 30 or np.median(rgb.min(axis=2)) > 100:
        return None
    glyphs = np.zeros(white.shape, dtype=bool)
    glyphs[a:b] = inset
    mask = cv2.dilate(glyphs.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))).astype(bool)
    protected = (np.ptp(rgb, axis=2) > 67) | (tile[:, :, 3] <= 16)
    mask &= ~protected
    # The nearest independent line is frequently a persistent English caption.
    for start, end in candidates:
        if (start, end) != (a, b):
            mask[start:end] = False
            protected[start:end] = True
    if not mask.any() or mask.sum() > white.size * .48:
        return None
    paint_left = max(0, int(columns[0]) - 2)
    paint_top, paint_bottom = max(0, a - 2), min(mask.shape[0], b + 2)
    patch = tile.copy()
    # On translucent banners the shadow and outline also live in Alpha. Nearby
    # clean rows and a second matching reference at the end prove the background.
    reference_end = max(0, top + a - margin)
    clean_rows = source[max(0, reference_end - 5):reference_end, left:end_x]
    reference = None
    if len(clean_rows) >= 4 and np.mean(tile[a:b, :, 3] < 246) > .12:
        candidate = np.rint(np.median(clean_rows, axis=0)).astype(np.uint8)
        candidate_int = candidate.astype(np.int16)
        agreement_above = np.max(np.abs(clean_rows.astype(np.int16) - candidate_int), axis=2) <= 3
        agreement_below = np.max(np.abs(source[-5:, left:end_x].astype(np.int16) - candidate_int), axis=2) <= 3
        if min(agreement_above.mean(), agreement_below.mean()) >= .97 and top + paint_bottom <= height - 5:
            reference = np.rint(np.median(np.concatenate((clean_rows, source[-5:, left:end_x])), axis=0)).astype(np.uint8)
    if reference is not None:
        from scipy import ndimage
        deviation = np.max(np.abs(tile.astype(np.int16) - reference.astype(np.int16)), axis=2)
        old_ink = (deviation > 3) & ~protected
        above = max((end + 2 for start, end in candidates if end <= a), default=0)
        next_line = min((start for start, end in candidates if start >= b), default=len(tile))
        cutoff = min(next_line - 2 if next_line < len(tile) else len(tile), b + margin)
        old_ink[:max(above, a - margin)] = False
        old_ink[cutoff:] = False
        connectivity = np.ones((3, 3))
        components, _ = ndimage.label(old_ink, connectivity)
        labels = np.unique(components[glyphs])
        old_ink = np.isin(components, labels[labels != 0])
        if next_line < len(tile):
            # Recover the small detached outline fragments that touched the erased line.
            # Components that still reach the next subtitle are kept as part of it.
            remaining, _ = ndimage.label((deviation > 3) & ~old_ink, connectivity)
            adjacent = ndimage.binary_dilation(old_ink, structure=connectivity)
            fringe = np.unique(remaining[cutoff:next_line][adjacent[cutoff:next_line]])
            outside = np.unique(np.r_[remaining[:cutoff].ravel(), remaining[next_line:].ravel()])
            old_ink |= np.isin(remaining, np.setdiff1d(fringe, outside)) & ~protected
            faint = (deviation > 2) & ndimage.binary_dilation(old_ink, structure=connectivity) & ~protected
            old_ink[b:next_line - 2] |= faint[b:next_line - 2]
        patch[old_ink] = np.broadcast_to(reference, tile.shape)[old_ink]
    else:
        repaired = cv2.inpaint(np.ascontiguousarray(rgb), mask.astype(np.uint8), 5, cv2.INPAINT_TELEA)
        patch[mask, :3] = repaired[mask]
    return (left, top), patch, (paint_left, paint_top, right-left, paint_bottom), protected, b-a, reference is not None


def paint_opaque_label(repaired, text, font_path):
    if repaired is None:
        return None
    origin, pixels, (x, y, right, bottom), protected, height, gradient = repaired
    try:
        layer = outlined_translation(text, (right - x, bottom - y), height, font_path, protected[y:bottom, x:right],
                                     scale=2 if gradient else 1, compact=height <= 10 and not gradient)
    except GameLayoutFitError:
        return None
    patch = Image.fromarray(pixels)
    patch.alpha_composite(layer, (x, y))
    mode = "渐变横幅修补与排字" if gradient else "文字蒙版修补与排字"
    return origin, patch, mode


def recover_opaque_label(source, box, text, font_path):
    x, y, right, bottom = box
    previous = None
    for margin in range(2, 13, 2):
        expanded = (max(0, x - margin), max(0, y - margin),
                    min(source.shape[1], right + margin), min(source.shape[0], bottom + margin))
        repaired = opaque_label(source, expanded)
        if repaired is None:
            previous = None
            continue
        (left, top), clean, *_ = repaired
        erased = np.any(clean != source[top:top + clean.shape[0], left:left + clean.shape[1]], axis=2)
        rows, columns = np.nonzero(erased)
        if not rows.size:
            previous = None
            continue
        l, t, r, b = columns.min(), rows.min(), columns.max() + 1, rows.max() + 1
        bounds = (left + l, top + t, left + r, top + b)
        overlap = min(right, bounds[2]) - max(x, bounds[0])
        if overlap < .60 * min(right - x, r - l) or max(y, bounds[1]) >= min(bottom, bounds[3]):
            previous = None
            continue
        ink = erased[t:b, l:r]
        # Require the source-ink footprint to agree at two search sizes.
        # A cropped half of the label can already fit a translated draft.
        if previous is not None and bounds == previous[0] and np.array_equal(ink, previous[1]):
            painted = paint_opaque_label(previous[2], text, font_path)
            if painted is not None:
                return painted
        previous = bounds, ink, repaired


def outlined_panel_label(source, region, font_path):
    import cv2

    box = region["box"]
    x, y, right, bottom = box
    crop = source[y:bottom, x:right]
    height, width = crop.shape[:2]
    original = region.get("text", "").strip()
    if (not original or not 12 <= height <= 56 or width < height * 1.8
            or np.any(crop[:, :, 3] != 255)):
        return None

    rgb = crop[:, :, :3]
    luminance = rgb @ np.array([.299, .587, .114])
    edge = np.concatenate((luminance[0], luminance[-1], luminance[:, 0], luminance[:, -1]))
    if np.ptp(np.percentile(edge, [5, 95])) > 34:
        return None
    delta = luminance - np.median(edge)
    low, high = np.percentile(delta, [7, 93])
    polarity = 1 if high > -low else -1
    peak, opposite = (high, -low) if polarity > 0 else (-low, high)
    if peak < 54 or peak < 1.55 * opposite:
        return None
    strength = polarity * delta
    body = strength >= max(34, .47 * peak)
    if not .035 < body.mean() < .36:
        return None
    shapes = cv2.connectedComponentsWithStats(body.astype(np.uint8), connectivity=8)[2][1:]
    if (sum(shape[4] >= 4 for shape in shapes) < 2
            or any(shape[2] >= width * .48 or shape[3] >= height - 3 for shape in shapes)):
        return None

    erase = cv2.dilate(body.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))).astype(bool)
    if erase[[0, -1]].any() or erase[:, [0, -1]].any():
        return None
    bands = line_bands(body, 2)
    heights = [end - start for start, end in bands]
    if len(bands) != len(original.splitlines()) or min(heights) < 6:
        return None
    glyph_height = int(np.median(heights))
    # A separated mark can be a control or ornament inside the OCR rectangle.
    max_gap = max(6, .7 * glyph_height)
    for start, end in bands:
        columns = np.flatnonzero(body[start:end].any(axis=0))
        if np.diff(columns).max(initial=0) - 1 > max_gap:
            return None
    rows, columns = np.nonzero(body)
    left = max(0, int(columns.min()) - 1)
    top, low = max(0, int(rows.min()) - 2), min(height, int(rows.max()) + 3)
    fill = tuple(map(int, np.median(rgb[body & (strength >= .84 * peak)], axis=0)))
    regular = Path(font_path).with_name("msyh.ttc")
    if regular.is_file():
        font_path = str(regular)
    try:
        stamp = game_layout_stamp(region["translation"], (width - left, low - top), font_path, fill,
                                  source_size=glyph_height + 2, compact=True)
    except GameLayoutFitError:
        return None

    restored = cv2.inpaint(np.ascontiguousarray(rgb), erase.astype(np.uint8), 3, cv2.INPAINT_NS)
    patch = crop.copy()
    patch[erase, :3] = restored[erase]
    output = Image.fromarray(patch)
    output.alpha_composite(stamp, (left, top))
    return (x, y), output


def compact_control_label(source, region, font_path):
    import cv2

    x, y, right, bottom = region["box"]
    width, height = right - x, bottom - y
    original, translation = region.get("text", "").strip(), region["translation"].strip()
    if source.shape[0] > 64 or not 8 <= height <= 28 or width < height * 1.6:
        return None
    if not original.isalpha() or len(original) > 12 or original == translation:
        return None
    margin = min(5, height // 3)
    top, end = max(0, y - margin), min(source.shape[0], bottom + margin + 1)
    tile = source[top:end, x:right].copy()
    if not np.all(tile[:, :, 3] == 255):
        return None

    rgb = tile[:, :, :3]
    intensity = rgb.min(axis=2).astype(np.float32)
    row_level = np.percentile(intensity, 25, axis=1)
    foreground = (intensity - row_level[:, None] > 52) & (np.ptp(rgb, axis=2) < 65)
    bands = line_bands(foreground, 2)
    a, b = max(bands, key=lambda band: foreground[band[0]:band[1]].sum(), default=(0, 0))
    if not 7 <= b - a <= height + margin or max(top + a, y) >= min(top + b, bottom):
        return None
    foreground[:a] = foreground[b:] = False
    _, xs = np.nonzero(foreground)
    if len(xs) < 25 or np.ptp(xs) < width * .35:
        return None
    left, end_x = max(0, int(xs.min()) - 2), min(width, int(xs.max()) + 3)

    # Keep common characters in place when narrow low-ink column boundaries
    # separate a simplified character from the neighboring glyphs.
    differing = [i for i, (old, new) in enumerate(zip(original, translation)) if old != new]
    partial = len(original) == len(translation) and 0 < len(differing) < len(original)
    if partial:
        first, last = differing[0], differing[-1] + 1
        advance = (int(np.ptp(xs)) + 1) / len(original)
        columns = foreground.sum(axis=0)
        edges = [left]
        for index in (first, last):
            if 0 < index < len(original):
                expected = round(int(xs.min()) + index * advance)
                candidates = range(max(left + 1, expected - 2), min(end_x, expected + 3))
                if not candidates:
                    return None
                edges.append(min(candidates, key=lambda col: (columns[col - 1] + columns[col], abs(col - expected))))
        edges.append(end_x)
        left, end_x = edges[0 if first == 0 else 1], edges[-1 if last == len(original) else -2]
        if end_x - left < 8:
            return None
        translation = translation[first:last]
    foreground[:, :left] = foreground[:, end_x:] = False
    if not foreground.any():
        return None
    fill = tuple(map(int, np.percentile(rgb[foreground], 90, axis=0)))
    mask = cv2.dilate(foreground.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
    mask[:, :left] = mask[:, end_x:] = 0
    if partial:
        cleaned = cv2.inpaint(np.ascontiguousarray(rgb), mask, 3, cv2.INPAINT_TELEA)
        tile[mask != 0, :3] = cleaned[mask != 0]
    else:
        for index, line in enumerate(mask):
            replaced, clean = np.flatnonzero(line), np.flatnonzero(line == 0)
            if len(replaced) and len(clean) < 2:
                return None
            for channel in range(3):
                tile[index, replaced, channel] = np.rint(np.interp(replaced, clean, rgb[index, clean, channel])).astype(np.uint8)
    lift = max(0, a - 2)
    try:
        layer = outlined_translation(translation, (end_x - left, min(len(tile), b + 3) - lift),
                                     b - a + 1, font_path, fill=fill, outline="#211925")
    except ValueError:
        return None
    patch = Image.fromarray(tile)
    patch.alpha_composite(layer, (left, lift))
    return (x, top), patch


def detached_logo_caption(original, region, font_path):
    from scipy import ndimage

    if region.get("manualWorkflow"):
        return None
    x, y, right, bottom = region["box"]
    width, height = right - x, bottom - y
    if not 8 <= height <= min(65, original.height / 4) or width < 2 * height:
        return None

    source = np.asarray(original)
    alpha = source[:, :, 3]
    labels, count = ndimage.label(alpha > 40, np.ones((3, 3)))
    if count < 4:
        return None
    sizes = np.bincount(labels.ravel())
    artwork = sizes[1:].argmax() + 1
    margin = max(3, min(12, height // 3))
    glyphs = []
    for label, bounds in enumerate(ndimage.find_objects(labels), 1):
        rows, columns = bounds
        w, h = columns.stop - columns.start, rows.stop - rows.start
        if (label != artwork and sizes[label] >= 4 and w <= 1.7 * height and h <= 1.3 * height
                and x - margin <= columns.start < right and x < columns.stop <= right + margin
                and y - margin <= rows.start < bottom and y < rows.stop <= bottom + margin):
            glyphs.append(label)
    if len(glyphs) < 3 or sizes[artwork] < 4 * sum(sizes[glyphs]):
        return None

    distance, nearest = ndimage.distance_transform_edt(labels == 0, return_indices=True)
    erase = (alpha > 0) & (distance <= 2) & np.isin(labels[tuple(nearest)], glyphs)
    ys, xs = np.nonzero(erase)
    if np.ptp(xs) < width * .55 or np.ptp(ys) > height * 1.35:
        return None
    left, top = max(0, int(xs.min()) - 2), max(0, int(ys.min()) - 2)
    end, low = min(original.width, int(xs.max()) + 3), min(original.height, int(ys.max()) + 3)
    protected = ((alpha > 0) & ~erase)[top:low, left:end]
    local_erase = erase[top:low, left:end]
    patch = source[top:low, left:end].copy()
    edge_color = tuple(map(int, np.percentile(patch[local_erase & (patch[:, :, 3] > 40), :3], 30, axis=0)))
    lettering_height = int(np.ptp(ys)) + 1
    text = region["translation"].strip()
    if re.fullmatch(r"[\u3400-\u9fff]{2,6}", text) and len(text) * lettering_height * 1.35 <= end - left:
        text = "  ".join(text)
    regular = Path(font_path).with_name("msyh.ttc")
    try:
        layer = outlined_translation(text, (end - left, low - top), lettering_height,
                                     str(regular) if regular.is_file() else font_path, protected,
                                     centered=True, outline=edge_color, scale=3)
    except ValueError:
        return None
    if np.any((np.asarray(layer.getchannel("A")) > 0) & protected):
        return None
    patch[local_erase] = 0
    repaired = Image.fromarray(patch)
    repaired.alpha_composite(layer)
    return (left, top, end, low), repaired


def automatic_logo_layout(original, regions, protected_boxes, font_path):
    alpha = np.asarray(original.getchannel("A"))
    clipped = [region for region in regions if transparent_box_cuts_ink(alpha, region["box"])]
    if any(region.get("manualWorkflow") for region in clipped):
        raise ValueError("标题文字与装饰需要复核。请确认所有文字范围，再手动重绘或替换译图")

    result = {}
    output = None
    rendered = [None] * len(regions)
    for index, region in enumerate(regions):
        caption = detached_logo_caption(original, region, font_path)
        if caption is None:
            continue
        (left, top, right, bottom), patch = caption
        neighbors = [other["box"] for i, other in enumerate(regions) if i != index]
        neighbors.extend(box for box in rendered if box is not None)
        # Existing single-caption detection protects the underlying artwork by pixel.
        # Multiple requested lines must also have independent export rectangles.
        if len(regions) > 1:
            neighbors.extend(protected_boxes)
        if any(max(left, x) < min(right, end) and max(top, y) < min(bottom, low)
               for x, y, end, low in neighbors):
            continue
        if output is None:
            output = original.copy()
        output.paste(patch, (left, top))
        rendered[index] = [left, top, right, bottom]

    if clipped:
        retained = [index for index, region in enumerate(regions)
                    if rendered[index] is None and not region.get("manualWorkflow")]
        if retained:
            result["retainedLogoIndices"] = retained
    if output is not None:
        result.update(image=base64.b64encode(png(output)).decode("ascii"),
                      methods=["透明 Logo 小字排版"], renderedBoxes=rendered)
    return result


def flat_logo_caption(original, region, font_path):
    source = np.asarray(original)
    if np.any(source[:, :, 3] != 255):
        return None
    background = source[0, 0]
    foreground = np.any(source[:, :, :3] != background[:3], axis=2)
    if (foreground[[0, -1]].any() or foreground[:, [0, -1]].any() or foreground.mean() > 1 / 3):
        return None

    # The same flat color surrounds the artwork and fills gaps between glyphs.
    # Use the temporary alpha mask to identify components, keeping their original RGB.
    transparent = source.copy()
    transparent[:, :, 3] = foreground.astype(np.uint8) * 255
    caption = detached_logo_caption(Image.fromarray(transparent), region, font_path)
    if caption is None:
        return None
    bounds, lettering = caption
    patch = Image.new("RGBA", lettering.size, tuple(map(int, background)))
    patch.alpha_composite(lettering)
    output = original.copy()
    output.paste(patch, bounds[:2])
    return {"image": base64.b64encode(png(output)).decode("ascii"), "methods": ["纯色底 Logo 小字排版"],
            "renderedBoxes": [list(bounds)]}


def panel_text_strokes(window, protected, text):
    import cv2

    valid = (window[:, :, 3] == 255) & ~protected
    if valid.sum() < 14:
        return None
    rgb = window[:, :, :3].astype(np.int16)
    luma_weights = np.array([.30, .59, .11])
    lightness = rgb @ luma_weights
    background = np.median(rgb[valid & (lightness <= np.median(lightness[valid]))], axis=0).astype(np.int16)
    if background.max() > 100:
        return None
    delta = rgb - background
    brightness = delta @ luma_weights
    contrast = np.max(np.abs(delta), axis=2)
    if np.count_nonzero((contrast <= 20) & valid) < .45 * valid.sum():
        return None
    purple = (delta[:, :, 0] - delta[:, :, 1] >= 19) & (delta[:, :, 2] - delta[:, :, 1] >= 19)
    kernel = np.ones((3, 3), np.uint8)
    structure = cv2.dilate((purple & (delta.max(axis=2) >= 23) & valid).astype(np.uint8), kernel).astype(bool)
    strokes = (brightness >= 13) & (delta.max(axis=2) >= 24) & valid & ~structure
    if strokes.sum() < max(3, min(12, sum(character.isalnum() for character in text))):
        return None
    _, labels, stats, _ = cv2.connectedComponentsWithStats(strokes.astype(np.uint8))
    h, w = strokes.shape
    for index, (left, top, width, height, area) in enumerate(stats[1:], 1):
        component = labels == index
        if (width > 2 * h and area >= .25 * strokes.size) or (height >= h - 1 and width >= w * .47 and width > 12):
            return None
        vertical = (left <= 1 or left + width >= w - 1) and width <= 4 and height >= max(5, h * .70)
        horizontal = (top <= 1 or top + height >= h - 1) and height <= 2 and width >= max(8, w * .60)
        if vertical or horizontal:
            structure |= cv2.dilate(component.astype(np.uint8), kernel).astype(bool)
        elif area == 1 and brightness[component].max() < 35:
            strokes[component] = False
    strokes &= ~structure
    if not strokes.any():
        return None
    weak_ink = (brightness >= 1) & (delta.max(axis=2) >= 6) & valid & ~structure
    mask = strokes | (weak_ink & cv2.dilate(strokes.astype(np.uint8), kernel, iterations=2).astype(bool))
    if mask.sum() > .62 * valid.sum():
        return None
    colors = rgb[strokes]
    fill = tuple(map(int, np.median(colors[colors.max(axis=1) >= np.percentile(colors.max(axis=1), 70)], axis=0)))
    rows, columns = np.nonzero(strokes)
    ink = (columns.min(), rows.min(), columns.max() + 1, rows.max() + 1)
    return mask, structure, background, fill, ink


def grouped_panel_layout(source, output, regions, original_boxes, rendered_boxes, protected_boxes, font_path):
    import cv2

    height, width = source.shape[:2]
    regular = Path(font_path).with_name("msyh.ttc")
    panel_font = str(regular) if regular.is_file() else font_path
    occupied = [tuple(box) for box in original_boxes]
    occupied.extend(tuple(box) for box in protected_boxes)
    protected_pixels = np.any(source != output, axis=2) | (source[:, :, 3] != 255)
    union = np.zeros((height, width), dtype=bool)
    candidates = []
    for index, region in enumerate(regions):
        if rendered_boxes[index] is not None or region.get("manualWorkflow"):
            continue
        text, target = region.get("text", "").strip(), region["translation"].strip()
        x, y, right, bottom = occupied[index]
        if not text or "\n" in text or "\n" in target or not 6 <= bottom - y <= 20:
            continue
        protected = protected_pixels.copy()
        for other, (left, top, end, low) in enumerate(occupied):
            if other != index:
                protected[top:low, left:end] = True
        patch = source[y:bottom, x:right]
        resolved = panel_text_strokes(patch, protected[y:bottom, x:right], text)
        if resolved is None:
            continue
        mask, structure, background, fill, (ink_l, ink_t, ink_r, ink_b) = resolved
        protected[y:bottom, x:right] |= structure
        if right < width and ink_r >= right - x - 1:
            edge = source[y + ink_t:y + ink_b, right:right + 3, :3].astype(np.int16) - background
            exposed = ~protected[y + ink_t:y + ink_b, right:right + 3]
            purple = (edge[:, :, 0] - edge[:, :, 1] >= 19) & (edge[:, :, 2] - edge[:, :, 1] >= 19)
            if np.count_nonzero((edge @ np.array([.30, .59, .11]) >= 16) & ~purple & exposed) >= 3:
                continue
        line_font = font_for_lettering(panel_font, target)
        anchor = max(x, x + ink_l - 1)
        size = max(6, min(bottom - y, ink_b - ink_t + 1))
        expanded = expand_game_layout_box(source, occupied[index], occupied[index], occupied, (0, 0, width, height))
        boxes = ((anchor, y, right, bottom), (anchor, expanded[1], expanded[2], expanded[3]))
        for left, top, end, low in dict.fromkeys(boxes):
            if left >= end or top >= low:
                continue
            dimensions = (end - left, low - top)
            try:
                fitted = game_layout_plan(target, dimensions, line_font, source_size=size, compact=True)
                if fitted["size"] < 8 or len(fitted["lines"]) != 1:
                    continue
                stamp = game_layout_stamp(target, dimensions, line_font, fill, source_size=size, compact=True)
            except GameLayoutFitError:
                continue
            if not stamp.getbbox() or np.any((np.asarray(stamp)[:, :, 3] > 0) & protected[top:low, left:end]):
                continue
            union[y:bottom, x:right] |= mask
            occupied.append((left, top, end, low))
            candidates.append((index, mask, background, (left, top), stamp))
            break
    if not candidates:
        return 0

    # One background repair for all eligible labels; always paste under each original ink mask.
    clean = cv2.inpaint(np.ascontiguousarray(source[:, :, :3]), union.astype(np.uint8), 3, cv2.INPAINT_NS)
    accepted = 0
    for index, mask, background, (left, top), stamp in candidates:
        x, y, right, bottom = occupied[index]
        old = np.max(np.abs(source[y:bottom, x:right, :3].astype(np.int16) - background), axis=2)
        restore = clean[y:bottom, x:right]
        residual = np.max(np.abs(restore.astype(np.int16) - background), axis=2)
        if np.count_nonzero(mask & (residual >= 28)) > .10 * np.count_nonzero(mask & (old >= 28)):
            continue
        output[y:bottom, x:right, :3][mask] = restore[mask]
        stamp_box = (left, top, left + stamp.width, top + stamp.height)
        region = output[top:stamp_box[3], left:stamp_box[2]]
        region[:] = np.asarray(Image.alpha_composite(Image.fromarray(region), stamp))
        ys, xs = np.nonzero(mask)
        sx, sy, sr, sb = stamp.getbbox()
        rendered_boxes[index] = [int(min(x + xs.min(), left + sx)), int(min(y + ys.min(), top + sy)),
                                 int(max(x + xs.max() + 1, left + sr)), int(max(y + ys.max() + 1, top + sb))]
        accepted += 1
    return accepted


def colored_panel_patch(source, region, occupied, font_path):
    import cv2

    x, y, right, bottom = region["box"]
    height, width = source.shape[:2]
    text = region.get("text", "").strip()
    translation = region["translation"].strip()
    if (not text or not translation or "\n" in text or "\n" in translation
            or not 12 <= bottom - y <= 32 or right - x < 2 * (bottom - y)):
        return None

    left, top = max(0, x - 2), max(0, y - 4)
    end, low = min(width, right + min(14, bottom - y)), min(height, bottom + 4)
    window = source[top:low, left:end]
    if np.any(window[:, :, 3] != 255):
        return None

    rgb = window[:, :, :3].astype(np.int16)
    red, green, blue = rgb.transpose(2, 0, 1)
    chromatic = (blue - red >= 30) & (blue - green >= 16) & (green >= 82)
    margin = x - left
    # Ignore an icon in the expansion margin when a clean gap separates it from the OCR box.
    if margin >= 2 and chromatic[:, :margin].any():
        clear = ~chromatic.any(axis=0)
        gaps = np.flatnonzero(clear[:margin + 1] & clear[1:margin + 2])
        if gaps.size:
            chromatic[:, :int(gaps[-1])] = False
    bands = line_bands(chromatic, 2)
    if len(bands) != 1:
        return None
    a, b = bands[0]
    if (not 6 <= b - a <= bottom - y + 2
            or min(top + b, bottom) - max(top + a, y) < .75 * (b - a)):
        return None

    chromatic[:a] = False
    chromatic[b:] = False
    _, labels, stats, _ = cv2.connectedComponentsWithStats(chromatic.astype(np.uint8), connectivity=8)
    core = (labels > 0) & (stats[:, cv2.CC_STAT_AREA][labels] >= 2)
    _, xs = np.nonzero(core)
    if (not xs.size or np.ptp(xs) < (right - x) * .37
            or len(xs) > .56 * (right - x) * (bottom - y)):
        return None
    fill = tuple(map(int, np.median(rgb[core & (green >= np.percentile(green[core], 65))], axis=0)))

    # White numeric suffixes on stat labels belong to the same line. Only replace
    # them when the complete numeric suffix is carried unchanged into the translation.
    numeric_tail = r"[+\-−]?\d+(?:[.,]\d+)?[%％]?$"
    source_number = re.search(numeric_tail, text)
    target_number = re.search(numeric_tail, translation)
    digits = (red >= 120) & (np.ptp(rgb, axis=2) < 35)
    digits[:a] = False
    digits[b:] = False
    digits[:, :int(xs.max()) + 1] = False
    digit_fill = None
    if digits.sum() >= 8:
        if not source_number or not target_number or source_number[0] != target_number[0]:
            return None
        digit_fill = np.median(rgb[digits], axis=0).astype(np.uint8)
        core |= digits

    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    mask = cv2.dilate(core.astype(np.uint8), kernel).astype(bool)
    if mask[[0, -1]].any() or mask[:, [0, -1]].any():
        return None
    protected = np.zeros(mask.shape, dtype=bool)
    for l, t, r, d in occupied:
        l, t, r, d = max(left, l), max(top, t), min(end, r), min(low, d)
        if l < r and t < d:
            protected[t - top:d - top, l - left:r - left] = True
    if (mask & protected).any():
        return None

    ring = cv2.dilate(mask.astype(np.uint8), kernel).astype(bool) & ~mask & ~protected
    if ring.sum() < 16:
        return None
    background_limit = np.percentile(rgb[ring].max(axis=1), 95)
    if background_limit > 90:
        return None
    clean = cv2.inpaint(np.ascontiguousarray(window[:, :, :3]), mask.astype(np.uint8), 3, cv2.INPAINT_NS)
    if np.percentile(clean[mask].max(axis=1), 95) > background_limit + 8:
        return None

    start = left + int(xs.min()) - 1
    paint_top, paint_bottom = max(top, top + a - 1), min(low, top + b + 2)
    size = (end - start, paint_bottom - paint_top)
    regular = Path(font_path).with_name("msyh.ttc")
    font_path = font_for_lettering(str(regular) if regular.is_file() else font_path, translation)
    try:
        plan = game_layout_plan(translation, size, font_path, source_size=b - a + 1, compact=True)
        if len(plan["lines"]) != 1:
            return None
        stamp = game_layout_stamp(translation, size, font_path, fill, source_size=b - a + 1, compact=True)
    except GameLayoutFitError:
        return None

    bounds = np.s_[paint_top - top:paint_bottom - top, start - left:end - left]
    pixels = np.array(stamp)
    ink = pixels[:, :, 3] > 0
    available = ~protected[bounds] & (mask[bounds] | (rgb[bounds].max(axis=2) <= background_limit + 8))
    if not ink.any() or (ink & ~available).any():
        return None
    if digit_fill is not None:
        number_x = round(plan["inset"] + plan["font"].getlength(translation[:target_number.start()]))
        pixels[:, number_x:, :3] = digit_fill

    result = window.copy()
    result[:, :, :3][mask] = clean[mask]
    patch = Image.fromarray(result)
    patch.alpha_composite(Image.fromarray(pixels), (start - left, paint_top - top))
    return (left, top), patch


def multiline_panel_patch(source, region, occupied, font_path):
    x, y, right, bottom = region["box"]
    width, height = right - x, bottom - y
    translation = region["translation"].strip()
    if (width < 64 or not 17 <= height <= 30 or len(translation.splitlines()) != 2
            or len(region.get("text", "").strip().splitlines()) != 2):
        return None

    left, top = max(0, x - 4), max(0, y - 4)
    end, low = min(source.shape[1], right + 4), min(source.shape[0], bottom + 4)
    window = source[top:low, left:end]
    green = window[:, :, 1].astype(np.int16)
    protected = window[:, :, 3] != 255
    inside = np.s_[y - top:bottom - top, x - left:right - left]
    for a, b, c, d in occupied:
        if (a, b, c, d) != (x, y, right, bottom) and max(a, left) < min(c, end) and max(b, top) < min(d, low):
            protected[max(b, top) - top:min(d, low) - top, max(a, left) - left:min(c, end) - left] = True
    if protected[inside].any():
        return None
    dark = green[~protected & (green < 85)]
    if not dark.size:
        return None
    level = int(np.bincount(dark).argmax())
    anchors = (np.abs(green - level) <= 2) & ~protected
    if level > 65 or anchors.sum() < .30 * (~protected).sum():
        return None
    bright = (green > level + 6) & ~protected
    mask = bright[inside]
    rows = np.flatnonzero(mask.sum(axis=1) >= 3)
    bands = np.split(rows, np.flatnonzero(np.diff(rows) > 1) + 1)
    if len(bands) != 2 or any(not 4 <= len(band) <= 10 for band in bands) or mask.sum() > .58 * mask.size:
        return None
    if (bright[max(0, y - top - 1):y - top, x - left:right - left].any()
            or bright[bottom - top:bottom - top + 1, x - left:right - left].any()):
        return None

    clean = window[inside].copy()
    # Interpolate each colour along columns where both sides of the ink still show the panel.
    for column in np.flatnonzero(mask.any(axis=0)):
        local = x - left + column
        known = np.flatnonzero(anchors[:, local])
        before = np.flatnonzero(mask[:, column]) + y - top
        if len(known) < 3 or known[0] >= before[0] or known[-1] <= before[-1]:
            return None
        for channel in range(3):
            clean[mask[:, column], column, channel] = np.rint(np.interp(before, known, window[known, local, channel]))
    regular = Path(font_path).with_name("msyh.ttc")
    font = str(regular) if regular.is_file() else font_path
    color = tuple(map(int, np.median(window[inside][:, :, :3][mask], axis=0)))
    try:
        stamp = game_layout_stamp(translation, (width, height), font, color, source_size=8, compact=True, preserve_lines=True)
    except GameLayoutFitError:
        return None
    return (x, y), Image.alpha_composite(Image.fromarray(clean), stamp)


def adjacent_panel_pairs(regions, rendered_boxes):
    pending = []
    for index, region in enumerate(regions):
        x, y, right, bottom = region["box"]
        text, translation = region.get("text", "").strip(), region["translation"].strip()
        if (rendered_boxes[index] is None and not region.get("manualWorkflow") and right - x >= 64
                and 6 <= bottom - y <= 14 and len(text.splitlines()) == len(translation.splitlines()) == 1):
            pending.append(index)

    def follows(first, second):
        x, _y, right, bottom = regions[first]["box"]
        left, top, end, _low = regions[second]["box"]
        widths = right - x, end - left
        return abs(x - left) <= 2 and 0 <= top - bottom <= 2 and min(widths) >= .80 * max(widths)

    for first in sorted(pending, key=lambda index: regions[index]["box"][1]):
        if rendered_boxes[first] is not None:
            continue
        matches = [index for index in pending if rendered_boxes[index] is None and follows(first, index)]
        if len(matches) != 1:
            continue
        second = matches[0]
        # A lower line near two possible upper lines is not a reliable pair.
        if sum(rendered_boxes[index] is None and follows(index, second) for index in pending) != 1:
            continue
        yield first, second


def adjacent_panel_lines(source, output, regions, occupied, rendered_boxes, font_path):
    applied = False
    for first, second in adjacent_panel_pairs(regions, rendered_boxes):
        upper, lower = regions[first], regions[second]
        a, b = upper["box"], lower["box"]
        x, y, right, bottom = min(a[0], b[0]), a[1], max(a[2], b[2]), b[3]
        area = np.s_[y:bottom, x:right]
        if np.any(output[area] != source[area]):
            continue
        pair = {"box": [x, y, right, bottom],
                "text": upper["text"].strip() + "\n" + lower["text"].strip(),
                "translation": upper["translation"].strip() + "\n" + lower["translation"].strip()}
        protected = [box for index, box in enumerate(occupied) if index not in (first, second)]
        patch = multiline_panel_patch(source, pair, protected, font_path)
        if patch is None:
            continue
        pixels = np.asarray(patch[1])
        changed = np.any(pixels != source[area], axis=2)
        split = (a[3] + b[1]) // 2 - y
        first_half, second_half = changed[:split], changed[split:]
        if not first_half.any() or not second_half.any():
            continue
        for index, mask, top in ((first, first_half, y), (second, second_half, y + split)):
            rows, cols = np.nonzero(mask)
            rendered_boxes[index] = [int(x + cols.min()), int(top + rows.min()),
                                     int(x + cols.max() + 1), int(top + rows.max() + 1)]
        output[area] = pixels
        applied = True
    return applied


def bright_control_label(source, region, occupied, font_path, min_clip=3):
    import cv2
    from scipy import ndimage

    x, y, right, bottom = region["box"]
    text = region.get("text", "").strip()
    target = region["translation"].strip()
    if (not re.fullmatch(r"[\u3040-\u30ff\u3400-\u9fff]{2,4}", text)
            or not 2 <= len(target) <= 7 or "\n" in target
            or not 12 <= bottom - y <= 28 or not 25 <= right - x <= 90):
        return None
    left, top = max(0, x - 5), max(0, y - 9)
    end, low = min(source.shape[1], right + 6), min(source.shape[0], bottom + 7)
    window = source[top:low, left:end]
    rgb, alpha = window[..., :3].astype(np.int16), window[..., 3]
    high, low_rgb = rgb.max(axis=2), rgb.min(axis=2)
    spread = high - low_rgb
    visible = (low_rgb >= 120) & (spread <= 28) & (alpha >= 210)
    bands = [(a, b) for a, b in line_bands(visible, 2) if b - a >= 7 and max(a+top, y) < min(b+top, bottom)]
    if len(bands) != 1:
        return None
    a, b = bands[0]
    if (a < 1 or b >= low - top - 1 or max(y - (a + top), b + top - bottom) < min_clip):
        return None

    core = np.zeros_like(visible)
    core[a:b] = visible[a:b]
    _, columns = np.nonzero(core)
    start, finish = int(columns.min()), int(columns.max()) + 1
    if start < 2 or finish + 2 > end - left or finish - start < .40 * (right - x):
        return None
    protected = (spread > 43) | (alpha < 175) | (visible & ~core)
    # OCR boxes can touch the adjacent percent line. A disjoint bright line stays
    # protected by its pixels, even if its loose rectangle begins a few rows early.
    for l, t, r, d in occupied:
        l, t, r, d = max(left, l), max(top, t), min(end, r), min(low, d)
        if l < r and t < d and t < y + (bottom - y) / 2 < d:
            protected[t-top:d-top, l-left:r-left] = True
    if (core & protected).any():
        return None
    mask = cv2.dilate(core.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
    mask &= (high > 16) & ~protected
    background = (high <= 95) & ~mask & ~protected
    distances, nearest = ndimage.distance_transform_edt(~background, return_indices=True)
    if not background.any() or np.percentile(distances[mask], 95) > 6:
        return None

    write_left, write_top = max(0, start - 1), a - 1
    write_right, write_bottom = min(end-left, max(finish + 1, right-left)), b + 1
    size = (write_right - write_left, write_bottom - write_top)
    try:
        stamp = outlined_translation(target, size, b - a + 1, font_path,
                                     protected[write_top:write_bottom, write_left:write_right], centered=True, compact=True)
    except GameLayoutFitError:
        return None
    if len(text) == len(target) == 2:
        ink = stamp.crop(stamp.getbbox())
        source_size = (finish - start + 2, b - a + 2)
        if all(old <= new <= 1.3 * old and new <= limit for old, new, limit in zip(ink.size, source_size, size)):
            fitted = Image.new("RGBA", size)
            fitted.alpha_composite(ink.resize(source_size, Image.Resampling.LANCZOS), (0, 0))
            writable = ~protected[write_top:write_bottom, write_left:write_right]
            if not ((np.asarray(fitted)[..., 3] > 0) & ~writable).any():
                stamp = fitted
    pixels = window.copy()
    pixels[mask, :3] = window[tuple(nearest)][mask, :3]
    patch = Image.fromarray(pixels)
    patch.alpha_composite(stamp, (write_left, write_top))
    return (left, top), patch


def shared_outline_status_row(name, source, box):
    x, y, right, bottom = box
    if not (8 <= bottom-y <= 32 and 20 <= right-x <= 160):
        return False
    name = name.lower()
    return ("status" in name
            or ("mainframe" in name and np.any(source[y:bottom, x:right, 3] <= 16)))


def shared_outline_background(actual, protected, held_out_errors=None):
    fits = []
    for transpose in (False, True):
        source = actual.swapaxes(0, 1) if transpose else actual
        blocked = protected.T if transpose else protected
        # Use the two outer rows/columns as support. The adjacent ones are held
        # out, so a fitted texture or nearby border cannot validate itself.
        anchors = ~(blocked[:2].any(axis=0) | blocked[-2:].any(axis=0))
        held_out = ~blocked[[2, -3], :] & anchors[None, :]
        if held_out.sum() < 16:
            continue
        amount = np.linspace(0., 1., len(source))[:, None, None]
        above = np.median(source[:2], axis=0)
        below = np.median(source[-2:], axis=0)
        predicted = np.rint(above * (1 - amount) + below * amount).astype(np.uint8)
        error = np.max(np.abs(source[[2, -3]] - predicted[[2, -3]]), axis=2)
        p95 = float(np.percentile(error[held_out], 95))
        if held_out_errors is not None:
            held_out_errors.append(p95)
        if p95 <= 1:
            supported = np.broadcast_to(anchors, blocked.shape)
            fits.append((p95, predicted.swapaxes(0, 1) if transpose else predicted,
                         supported.T if transpose else supported))
    return min(fits, key=lambda fit: fit[0]) if fits else None


def read_outline_reference(original, profile):
    encoded = profile.get("outlineReference")
    if not encoded:
        return None
    with Image.open(io.BytesIO(base64.b64decode(encoded, validate=True))) as reference:
        return np.array(reference.convert("RGBA")) if reference.size == original.size else None


def verified_outline_reference(actual, protected, reference, inner):
    if reference is None:
        return None
    diff = np.max(np.abs(actual - reference), axis=2)
    edges = (np.s_[:2], np.s_[-2:], np.s_[:, :2], np.s_[:, -2:])
    errors = []
    for side in edges:
        residual = diff[side][~protected[side]]
        if residual.size < 10:
            return None
        errors.append(float(np.percentile(residual, 95)))
    if max(errors) > 1:
        return None
    # A sibling can contain its own captions. Independently verify that the
    # candidate's interior follows its own clean substrate before copying it.
    fit = shared_outline_background(reference.astype(np.int16), protected)
    if fit is None:
        return None
    _, expected, supported = fit
    difference = np.max(np.abs(reference.astype(np.int16) - expected), axis=2)
    if not supported[inner].all() or (difference[inner] > 1).any():
        return None
    return (max(errors), reference, supported)


def shared_outline_patch(source, region, occupied, font_path, clean_reference=None, diagnostic=None, neighbor_boxes=()):
    from scipy import ndimage

    x, y, right, bottom = region["box"]
    text = region.get("text", "").strip()
    translation = region["translation"].strip()
    if diagnostic is not None:
        diagnostic["reason"] = "unsupported_geometry"
    if (not text or not translation or "\n" in text or "\n" in translation
            or not (5 <= bottom-y <= 32) or not (10 <= right-x <= 240)):
        return None
    left, top = max(0, x-3), max(0, y-4)
    end, low = min(source.shape[1], right+3), min(source.shape[0], bottom+4)
    if y-top < 3 or low-bottom < 3:
        if diagnostic is not None:
            diagnostic["reason"] = "insufficient_border"
        return None
    window = source[top:low, left:end]
    actual = window.astype(np.int16)
    protected = np.zeros(window.shape[:2], dtype=bool)
    for l, t, r, b in occupied:
        l, t, r, b = max(l, left), max(t, top), min(r, end), min(b, low)
        if l < r and t < b:
            protected[t-top:b-top, l-left:r-left] = True

    area = np.s_[y-top:bottom-top, x-left:right-left]
    reference = clean_reference[top:low, left:end] if clean_reference is not None else None
    errors = [] if diagnostic is not None else None
    fit = verified_outline_reference(actual, protected, reference, area) or shared_outline_background(actual, protected, errors)
    if fit is None:
        if diagnostic is not None:
            diagnostic.update(reason="background_p95_exceeded" if errors else "no_clean_holdout",
                              p95=min(errors) if errors else None)
        return None
    p95, background, supported = fit
    if diagnostic is not None:
        diagnostic.update(reason="glyph_not_isolated", p95=p95)
    delta = actual - background
    residual = np.max(np.abs(delta), axis=2)

    rgb = actual[:, :, :3]
    luminance = rgb @ np.array([.299, .587, .114])
    brightness = delta[:, :, :3] @ np.array([.299, .587, .114])
    core = (delta[:, :, :3].max(axis=2) >= 20) & (brightness >= 12) & (window[:, :, 3] >= 128)
    in_box = np.zeros_like(protected)
    in_box[area] = True
    core &= in_box
    if not core.any():
        return None
    strength = np.percentile(brightness[core], 75)
    core &= brightness >= max(18, .60 * strength)
    if not core.any():
        return None
    neighbors = np.ones((3, 3), dtype=bool)
    _, nearest_core = ndimage.distance_transform_edt(~core, return_indices=True)
    colour = delta[:, :, :3].astype(np.float32)
    strong = colour[tuple(nearest_core)]
    same_ink = np.sum(colour * strong, axis=2) >= .88 * np.linalg.norm(colour, axis=2) * np.linalg.norm(strong, axis=2)
    candidate_core = in_box & same_ink & (brightness >= 3) & (window[:, :, 3] >= 128)
    contiguous, _ = ndimage.label(candidate_core | core, structure=neighbors)
    # Include antialiased parts of the glyph with the same colour direction,
    # before adding the single ring of darker outline.
    core = np.isin(contiguous, np.unique(contiguous[core]))
    bands = line_bands(core, 2)
    if len(bands) != 1 or not core.any():
        return None
    a, b = bands[0]
    rows, cols = np.nonzero(core)
    if np.ptp(cols)+1 < (right-x) * .35 or b - a < 4 or (core & protected).any():
        return None

    # One pixel of connected shadow or coloured outline is allowed around the
    # glyphs. A continuation into the original frame or icon protects the whole row.
    around = ndimage.binary_dilation(core, structure=neighbors) & ~core
    _, nearest = ndimage.distance_transform_edt(~core, return_indices=True)
    magenta = (rgb[:, :, 0] - rgb[:, :, 1] >= 20) & (rgb[:, :, 2] - rgb[:, :, 1] >= 20)
    rim = around & (residual > 1) & (luminance <= luminance[tuple(nearest)] + 1)
    rim |= around & (residual > 1) & magenta
    mask = core | rim
    continuation = ndimage.binary_dilation(mask, structure=neighbors) & ~mask & (residual > 1)
    if diagnostic is not None:
        contact = mask | continuation
        adjacent = np.zeros_like(protected)
        for l, t, r, d in neighbor_boxes:
            l, t, r, d = max(l, left), max(t, top), min(r, end), min(d, low)
            if l < r and t < d:
                adjacent[t-top:d-top, l-left:r-left] = True
        diagnostic.update(reason="outline_not_isolated", eraseRatio=float(mask.sum() / ((right-x)*(bottom-y))),
                          misErasedPixels=int(np.count_nonzero(mask & (residual <= p95))),
                          guardedOverlapPixels=int(np.count_nonzero(contact & protected)),
                          adjacentTextOverlapPixels=int(np.count_nonzero(contact & adjacent)),
                          unclassifiedContinuationPixels=int(np.count_nonzero(continuation & ~protected)))
    if (not rim.any() or continuation.any() or (mask & protected).any() or (mask & ~supported).any()
            or (mask & (residual <= 1)).any() or not in_box[mask].all()):
        return None

    rows, cols = np.nonzero(mask)
    l, t, r, d = int(cols.min()), int(rows.min()), int(cols.max()+1), int(rows.max()+1)
    right_pad = min(right-left, r+3)
    box = np.s_[t:d, l:right_pad]
    available = mask[box] | (residual[box] <= 1)
    fill = tuple(map(int, np.median(rgb[core], axis=0)))
    edge = tuple(map(int, np.percentile(rgb[rim], 25, axis=0)))
    try:
        stamp = outlined_translation(translation, (right_pad-l, d-t), d-t, font_path,
                                     ~available | protected[box], compact=(d-t <= 12), fill=fill, outline=edge)
    except GameLayoutFitError:
        if diagnostic is not None:
            diagnostic["reason"] = "translation_does_not_fit"
        return None
    rendered_ink = np.asarray(stamp.getchannel("A")) > 0
    if (rendered_ink & (~available | protected[box])).any():
        return None
    cleaned = window.copy()
    cleaned[mask] = background[mask]
    patch = Image.fromarray(cleaned)
    patch.alpha_composite(stamp, (l, t))
    final = np.asarray(patch).astype(np.int16)
    new_ink = np.zeros_like(mask)
    new_ink[box] = rendered_ink
    old_outline = int(np.count_nonzero(rim & ~new_ink & np.any(final != background, axis=2)))
    background_erased = int(np.count_nonzero(mask & (residual <= 1)))
    if diagnostic is not None:
        diagnostic.update(reason="composite_not_verified", remainingOutlinePixels=old_outline)
    if (old_outline or background_erased
            or (np.any(final != actual, axis=2) & ~(mask | new_ink)).any()):
        return None
    return (left, top), patch, {"p95": p95, "backgroundErased": background_erased, "remainingOutline": old_outline}


def connected_panel_outline(source, upper, lower, occupied, font_path):
    from scipy import ndimage

    first, second = upper["box"], lower["box"]
    x, y = min(first[0], second[0]), first[1]
    right, bottom = max(first[2], second[2]), second[3]
    left, top = max(0, x - 3), y - 4
    end, low = min(source.shape[1], right + 3), bottom + 6
    if top < 0 or low > source.shape[0]:
        return None
    window = source[top:low, left:end]
    actual = window.astype(np.int16)
    protected = window[..., 3] != 255
    for l, t, r, b in occupied:
        l, t, r, b = max(l, left), max(t, top), min(r, end), min(b, low)
        if l < r and t < b:
            protected[t-top:b-top, l-left:r-left] = True
    fit = shared_outline_background(actual, protected)
    if fit is None:
        return None
    p95, background, supported = fit
    delta = actual - background
    residual = np.max(np.abs(delta), axis=2)
    brightness = delta[..., :3] @ np.array([.299, .587, .114])

    # Follow connected foreground across the shared baseline. The search can
    # include the antialiasing immediately outside the OCR height.
    allowed = np.zeros_like(protected)
    allowed[y-top-1:bottom-top+2, x-left:right-left] = True
    core = allowed & (brightness >= 18)
    bands = line_bands(core, 3)
    if len(bands) != 2:
        return None
    split = (bands[0][1] + bands[1][0] + 1) // 2
    lines = (slice(y-top-1, split), slice(split, bottom-top+2))
    allowed.fill(False)
    for (a, b), (l, t, r, d), line in zip(bands, (first, second), lines):
        columns = np.nonzero(core[a:b])[1]
        if (not 4 <= b-a <= 14 or a+top < t-2 or b+top > d+2
                or np.ptp(columns)+1 < .55 * (r-l)):
            return None
        allowed[line, max(x, l-1)-left:min(right, r+1)-left] = True
    components, _ = ndimage.label(residual > 1, structure=np.ones((3, 3), dtype=bool))
    mask = np.isin(components, np.unique(components[core]))
    dark_outline = mask & (brightness < -2)
    if (not dark_outline.any() or (mask & (~allowed | protected | ~supported)).any()
            or (ndimage.distance_transform_cdt(~core, metric="chessboard")[mask] > 2).any()):
        return None

    restored = window.copy()
    restored[mask] = background[mask]
    patch = Image.fromarray(restored)
    ink = np.zeros_like(mask)
    for region, (a, b), line in zip((upper, lower), bands, lines):
        l, r = region["box"][0] - left, region["box"][2] - left
        selection = (line, slice(l, r))
        available = (mask[selection] | (residual[selection] <= 1)) & supported[selection] & ~protected[selection]
        fill = tuple(map(int, np.percentile(actual[a:b, :, :3][core[a:b]], 75, axis=0)))
        try:
            stamp = outlined_translation(region["translation"].strip(), (r-l, line.stop-line.start), b-a+1, font_path,
                                         ~available, compact=True, fill=fill)
        except GameLayoutFitError:
            return None
        ink[selection] = np.asarray(stamp.getchannel("A")) > 0
        patch.alpha_composite(stamp, (l, line.start))

    final = np.asarray(patch)
    old_outline = int(np.count_nonzero(dark_outline & ~ink & np.any(final != background, axis=2)))
    background_erased = int(np.count_nonzero(mask & (residual <= 1)))
    if old_outline or background_erased or (np.any(final != window, axis=2) & ~(mask | ink)).any():
        return None
    return (left, top), patch, split, {"p95": p95, "backgroundErased": background_erased, "remainingOutline": old_outline}


def retry_outline_layout(original, regions, profile, font_path):
    source = np.asarray(original)
    output = source.copy()
    prior = profile.get("priorLocalImage")
    if prior:
        with Image.open(io.BytesIO(base64.b64decode(prior, validate=True))) as image:
            if image.size != original.size:
                return {}
            output = np.array(image.convert("RGBA"))
    protect_boxes = profile.get("protectBoxes", [])
    original_boxes = [region["box"] for region in regions]
    reference = read_outline_reference(original, profile)
    boxes = [None] * len(regions)
    checks = []
    for index, region in enumerate(regions):
        guarded = protect_boxes + original_boxes[:index] + original_boxes[index+1:]
        if profile.get("outlineRetry") == "compact":
            result = compact_outline_caption(source, region, guarded, font_path)
        else:
            result, _ = verified_panel_outline(source, region, guarded, font_path, reference, dense=True)
        if result is None or isinstance(result, int):
            continue
        (x, y), patch, check = result
        view = np.s_[y:y+patch.height, x:x+patch.width]
        pixels = np.asarray(patch)
        changed = np.any(pixels != source[view], axis=2)
        if not changed.any() or (changed & np.any(output[view] != source[view], axis=2)).any():
            continue
        rows, columns = np.nonzero(changed)
        output[view][changed] = pixels[changed]
        boxes[index] = [x+int(columns.min()), y+int(rows.min()), x+int(columns.max())+1, y+int(rows.max())+1]
        checks.append({"index": index, **check})
    if not checks:
        return {}
    return {"image": base64.b64encode(png(Image.fromarray(output))).decode("ascii"),
            "renderedBoxes": boxes, "outlineRepairs": checks}


def same_panel_stat_text(source, translation):
    stat = r"[\u3400-\u9fff]+[ \t]*[:：]?[ \t]*[+\-−]?[0-9]+(?:[.,][0-9]+)?%?"
    line = rf"{stat}(?:[ \t]*[/／][ \t]*{stat})+"
    if not (re.fullmatch(line, source) and re.fullmatch(line, translation)):
        return False
    if re.sub(r"[ \t:：]", "", source) == re.sub(r"[ \t:：]", "", translation):
        return True
    fields = panel_stat_fields(source, translation)
    if fields is None:
        return False
    before, after = fields
    # A two-field stat often omits the repeated subject from its average.
    return (len(before) == 2 and before[0][1] == after[0][1] and before[1][1] == "平均"
            and after[1][1] == "平均" + before[0][1])


def panel_column_strip(source, box, occupied, radius=24):
    x, y, right, bottom = box
    left, top = max(0, x-4), max(0, y-radius)
    end, low = min(source.shape[1], right+4), min(source.shape[0], bottom+radius)
    window = source[top:low, left:end]
    forbidden = window[..., 3] != 255
    anchors = forbidden.copy()
    for l, t, r, b in occupied:
        l, t, r, b = max(l, left), max(t, top), min(r, end), min(b, low)
        if l < r and t < b:
            forbidden[t-top:b-top, l-left:r-left] = True
            anchors[max(0, t-top-1):b-top+1, l-left:r-left] = True
    return left, top, window, forbidden, anchors


def panel_column_modes(actual, anchors, rows, y, bottom):
    from collections import Counter

    for parity in (0, 1):
        training = ((rows < y-3) | (rows >= bottom+3)) & ((rows-y) % 2 == parity)
        background = np.zeros_like(actual[0])
        supported = np.zeros(actual.shape[1], dtype=bool)
        for col in range(actual.shape[1]):
            samples = actual[training & ~anchors[:, col], col]
            if len(samples) >= 6:
                background[col] = Counter(map(tuple, samples)).most_common(1)[0][0]
                supported[col] = (np.max(np.abs(samples-background[col]), axis=1) <= 1).mean() >= .53
        yield background, supported, training


def panel_column_holdout(residual, anchors, training, rows, y, bottom, box, distance=12):
    l, t, r, b = box
    # Test two unused rows above and below at every edited column.
    valid = np.flatnonzero(~training & ~anchors[:, l:r].any(axis=1))
    errors = {i: float(np.percentile(residual[i, l:r], 95)) for i in valid
              if y-distance <= rows[i] < bottom+distance and not t <= i < b}
    above = [errors[i] for i in sorted(errors, reverse=True) if i < t and errors[i] <= 1][:2]
    below = [errors[i] for i in sorted(errors) if i >= b and errors[i] <= 1][:2]
    return max(above+below) if len(above) == len(below) == 2 else None


def panel_stat_fields(source, translation, *, minimum_fields=2):
    field = re.compile(r"([\u3040-\u30ff\u3400-\u9fff]+)[ \t]*[:：]?[ \t]*([+\-−]?[0-9]+(?:[.,][0-9]+)?%?)")
    before, after = [[field.fullmatch(item.strip()) for item in text.split("/")] for text in (source, translation)]
    if len(before) < minimum_fields or len(before) != len(after) or not all(before + after):
        return None
    if any(a[2] != b[2] for a, b in zip(before, after)):
        return None
    return before, after


def panel_stat_outline(source, region, occupied, font_path):
    from scipy import ndimage

    # Change one label while keeping the value and all other fields in their original pixels.
    fields = panel_stat_fields(region.get("text", ""), region["translation"], minimum_fields=1)
    if fields is None:
        return None
    before, after = fields
    changed = [i for i, (a, b) in enumerate(zip(before, after)) if a[1] != b[1]]
    if len(changed) != 1:
        return None
    word = changed[0]
    x, y, right, bottom = region["box"]
    if not (5 <= bottom-y <= 14 and (18 if len(before) == 1 else 32) <= right-x <= 125):
        return None
    left, top, window, forbidden, anchors = panel_column_strip(source, region["box"], occupied)
    actual = window.astype(np.int16)
    rows = np.arange(top, top+len(window))
    field_mask = np.zeros_like(forbidden)
    field_mask[y-top:bottom-top, x-left:right-left] = True
    red, green, blue = actual[..., :3].transpose(2, 0, 1)
    blue_ink = field_mask & (blue-red >= 22) & (green >= 58)
    columns = np.flatnonzero(blue_ink.any(axis=0))
    groups = np.split(columns, np.flatnonzero(np.diff(columns) >= 5)+1)
    if len(groups) != len(before) or any(not len(group) for group in groups):
        return None
    group = groups[word]
    core = np.zeros_like(blue_ink)
    core[:, group[0]:group[-1]+1] = blue_ink[:, group[0]:group[-1]+1]
    if core.sum() < 8:
        return None

    for background, supported, training in panel_column_modes(actual, anchors, rows, y, bottom):
        residual = np.max(np.abs(actual-background), axis=2)
        zones, _ = ndimage.label(residual > 1, structure=np.ones((3, 3), dtype=bool))
        seeds = core & (residual > 1)
        if not seeds.any():
            continue
        mask = np.isin(zones, np.unique(zones[seeds]))
        distance = ndimage.distance_transform_cdt(~core, metric="chessboard")
        if ((mask & (forbidden | ~supported[None, :] | ~field_mask)).any()
                or (mask & ((distance > 2) | (blue_ink & ~core))).any()
                or (mask & ~blue_ink & (red >= 100) & (blue-red < 18)).any()):
            continue
        ys, xs = np.nonzero(mask)
        l, t, r, b = int(xs.min()), int(ys.min()), int(xs.max()+1), int(ys.max()+1)
        p95 = panel_column_holdout(residual, anchors, training, rows, y, bottom, (l, t, r, b))
        if p95 is None:
            continue
        area = np.s_[t:b, l:r]
        safe = (mask[area] | (residual[area] <= 1)) & ~forbidden[area] & supported[l:r]
        fill = tuple(map(int, np.percentile(actual[..., :3][core], 70, axis=0)))
        try:
            ink = outlined_translation(after[word][1], (r-l, b-t), b-t, font_path, ~safe, compact=True, fill=fill)
        except GameLayoutFitError:
            continue
        patch = window[area].copy()
        erase = mask[area]
        clean = np.broadcast_to(background[l:r], patch.shape)
        patch[erase] = clean[erase]
        final = Image.alpha_composite(Image.fromarray(patch), ink)
        painted = np.asarray(ink.getchannel("A")) > 0
        remainder = int(np.count_nonzero(erase & ~painted & np.any(np.asarray(final) != clean, axis=2)))
        if not remainder and painted.any():
            return (left+l, top+t), final, {"p95": p95, "backgroundErased": 0, "remainingOutline": remainder}
    return None


def flanked_panel_outline(source, region, occupied, font_path):
    from scipy import ndimage

    x, y, right, bottom = region["box"]
    source_text, translation = region.get("text", "").strip(), region["translation"].strip()
    if not (6 <= bottom-y <= 14 and 24 <= right-x <= 80):
        return None
    fields = panel_stat_fields(source_text, translation)
    if fields:
        after = fields[1]
        if not all(re.fullmatch(r"[\u3400-\u9fff]+", item[1]) for item in after):
            return None
        lettering = "/".join(a[1] + a[2] for a in after)
    elif (re.fullmatch(r"[\u3040-\u30ff\u3400-\u9fff]{3,8}", source_text)
          and re.fullmatch(r"[\u3400-\u9fff]{2,6}", translation)):
        lettering = translation
    else:
        return None
    left, top, window, forbidden, anchors = panel_column_strip(source, region["box"], occupied, radius=60)
    if x-1 < left or right+2 >= left+window.shape[1]:
        return None
    actual = window.astype(np.int16)
    rows = np.arange(top, top+len(actual))
    flanks = [x-1-left, right+2-left]
    fence = actual[:, flanks]
    beside_text = fence[y-top:bottom-top]
    reference = np.rint(np.median(beside_text, axis=0)).astype(np.int16)
    side_error = np.abs(fence-reference).max(axis=(1, 2))
    if np.percentile(side_error[y-top:bottom-top], 95) > 1:
        return None
    # The two guards identify the same flat substrate at different heights,
    # even when another label covers the nearest samples in some columns.
    related_rows = (side_error <= 1) & ~anchors[:, flanks].any(axis=1)
    contour_domain = np.zeros_like(forbidden)
    contour_domain[max(0, y-top-2):bottom-top+2, x-left:right-left+2] = True
    core_domain = np.zeros_like(forbidden)
    core_domain[y-top:bottom-top, x-left:right-left] = True
    red, green, blue = actual[..., :3].transpose(2, 0, 1)
    green_ink = (green-red >= 24) & (green-blue >= 18)
    blue_ink = (blue-red >= 22) & (green >= 57)
    if not fields and (green_ink & core_domain).sum() < 16:
        return None
    training_anchors = anchors | ~related_rows[:, None]
    for background, supported, training in panel_column_modes(actual, training_anchors, rows, y, bottom):
        delta = actual-background
        residual = np.max(np.abs(delta), axis=2)
        brightness = delta[..., :3] @ np.array([.299, .587, .114])
        core = core_domain & (brightness >= 18)
        if not fields:
            core &= green_ink
        if len(line_bands(core, 3)) != 1:
            continue
        labels, _ = ndimage.label(residual > 1, structure=np.ones((3, 3), dtype=bool))
        mask = np.isin(labels, np.unique(labels[core]))
        if ((mask & (forbidden | ~contour_domain | ~supported[None, :])).any()
                or (ndimage.distance_transform_cdt(~core, metric="chessboard")[mask] > 2).any()
                or not (mask & (brightness < -2)).any()):
            continue
        ys, xs = np.nonzero(mask)
        l, t, r, b = int(xs.min()), int(ys.min()), int(xs.max()+1), int(ys.max()+1)
        # Check the actual edges of the closed component independently of the
        # more distant columns used to select the reference rows.
        fences = [l-1, r]
        side_p95 = float(np.percentile(residual[t:b, fences], 95, axis=0).max())
        p95 = panel_column_holdout(residual, anchors, training, rows, y, bottom, (l, t, r, b), distance=60)
        if p95 is None or side_p95 > 1 or forbidden[t:b, fences].any():
            continue
        area = np.s_[t:b, l:r]
        available = (mask[area] | (residual[area] <= 1)) & ~forbidden[area] & supported[l:r]
        accents = []
        if fields:
            chromatic = actual[..., :3][core & blue_ink]
            neutral = actual[..., :3][core & (np.ptp(actual[..., :3], axis=2) < 24)]
            if len(chromatic) < 12 or len(neutral) < 8:
                continue
            fill = tuple(map(int, np.percentile(chromatic, 75, axis=0)))
            number_color = tuple(map(int, np.percentile(neutral, 80, axis=0)))
            separator_color = tuple(map(int, np.percentile(neutral, 30, axis=0)))
            for part in re.finditer(r"[+\-−]?\d+(?:[.,]\d+)?%?|/", lettering):
                accents.append((*part.span(), separator_color if part[0] == "/" else number_color))
        else:
            fill = tuple(map(int, np.percentile(actual[..., :3][core], 75, axis=0)))
        try:
            ink = outlined_translation(lettering, (r-l, b-t), b-t, font_path, ~available,
                                       compact=True, fill=fill, accents=accents)
        except GameLayoutFitError:
            continue
        patch = window[area].copy()
        clean = np.broadcast_to(background[l:r], patch.shape)
        erase = mask[area]
        patch[erase] = clean[erase]
        final = Image.alpha_composite(Image.fromarray(patch), ink)
        painted = np.asarray(ink.getchannel("A")) > 0
        remainder = int(np.count_nonzero(erase & ~painted & np.any(np.asarray(final) != clean, axis=2)))
        if painted.any() and not remainder:
            return (left+l, top+t), final, {"p95": max(p95, side_p95), "backgroundErased": 0, "remainingOutline": remainder}
    return None


def gradient_panel_outline(source, region, occupied, font_path):
    from scipy import ndimage

    x, y, right, bottom = region["box"]
    height, width = source.shape[:2]
    text, translation = region.get("text", "").strip(), region["translation"].strip()
    cropped = bottom >= height-1
    minimum, maximum = (48, 150) if cropped else (22, 48)
    if (not (8 <= bottom-y <= 16 and minimum <= right-x <= maximum)
            or x < 1 or right+16 > width or y < 12
            or not re.fullmatch(r"[\u3040-\u30ff\u3400-\u9fff]{3,18}", text)
            or not re.search(r"[\u3040-\u30ff]", text)
            or not re.fullmatch(r"[\u3400-\u9fff]{2,18}", translation)):
        return None
    left, top, end = x-1, y-11, right+4
    low = height-1 if cropped else min(height, bottom+7)
    if cropped:
        border = source[-1, left:right+16]
        if np.any((border[:, 3] != 0) & (border[:, :3].max(axis=1) > 1)):
            return None
    window = source[top:low, left:end]
    actual = window.astype(np.int16)
    forbidden = window[..., 3] != 255
    blocked_rows = np.zeros(len(actual), dtype=bool)
    for l, t, r, b in occupied:
        if max(end, l) < min(right+16, r) and max(top, t) < min(b, low):
            blocked_rows[max(top, t)-top:min(b, low)-top] = True
        l, t, r, b = max(l, left), max(t, top), min(r, end), min(b, low)
        if l < r and t < b:
            forbidden[t-top:b-top, l-left:r-left] = True
    # Alternating columns in the blank continuation independently establish the
    # color at each height. Other rows supply the horizontal color offsets.
    swatch = source[top:low, right+4:right+16].astype(np.int16)
    if np.any(swatch[..., 3] != 255):
        return None
    level = np.rint(np.median(swatch[:, ::2], axis=1)).astype(np.int16)
    errors = np.abs(swatch[:, 1::2]-level[:, None]).max(axis=2)
    shade_p95 = np.percentile(errors, 95, axis=1)
    shade_p95[blocked_rows] = np.inf
    rows = np.arange(top, low)
    offsets = actual-level[:, None]
    allowed = np.zeros_like(forbidden)
    allowed[y-top-4:min(low, bottom+3)-top, x-left:right-left+2] = True
    training_bands = [(rows < y-3) & ((rows-y) % 2 == parity) for parity in (0, 1)] if cropped else [(rows >= y-4) & (rows < y)]
    for band in training_bands:
        training = band & (shade_p95 <= 1)
        observed = training[:, None] & ~forbidden
        counted = observed.sum(axis=0)
        if (counted[x-left:right-left+2] < 3).any():
            continue
        samples = np.where(observed[..., None], offsets, np.nan)
        samples[:, counted == 0] = 0
        profile = np.rint(np.nanmedian(samples, axis=0)).astype(np.int16)
        supported = ((np.abs(offsets-profile).max(axis=2) <= 1) & observed).sum(axis=0) >= 3
        background = level[:, None]+profile
        delta = actual-background
        residual = np.abs(delta).max(axis=2)
        light = delta[..., :3] @ np.array([.299, .587, .114])
        core = allowed & (light >= 18)
        if len(line_bands(core, 3)) != 1:
            continue
        zones, _ = ndimage.label(residual > 1, structure=np.ones((3, 3), dtype=bool))
        mask = np.isin(zones, np.unique(zones[core]))
        if ((mask & (forbidden | ~allowed | ~supported[None, :])).any()
                or (ndimage.distance_transform_cdt(~core, metric="chessboard")[mask] > 2).any()
                or not (mask & (light < -2)).any()):
            continue
        yy, xx = np.nonzero(mask)
        l, t, r, b = int(xx.min()), int(yy.min()), int(xx.max()+1), int(yy.max()+1)
        if b >= len(actual) or r-l < .7 * (right-x) or np.any((background[mask] < 0) | (background[mask] > 255)):
            continue
        perimeter = residual[t:b][:, [l-1, r]]
        edges = float(np.percentile(perimeter, 95, axis=0).max())
        # At a crop edge both halves of the entire remaining clean strip must
        # pass. A complete panel must furnish two valid held-out rows on each side.
        valid = ~training & ~forbidden[:, l:r].any(axis=1) & (shade_p95 <= 1)
        upper = [float(np.percentile(residual[i, l:r], 95)) for i in np.flatnonzero(valid[:t])]
        upper = [error for error in upper if error <= 1][-2:]
        if cropped:
            if not valid[b:].all():
                continue
            lower = [float(np.percentile(half, 95)) for half in np.array_split(residual[b:, l:r], 2, axis=1)]
        else:
            lower = [float(np.percentile(row, 95)) for row in residual[b:, l:r][valid[b:]]]
            lower = [error for error in lower if error <= 1][:2]
        p95 = max([edges, *upper, *lower, float(shade_p95[t:b].max())])
        if len(upper) < 2 or len(lower) < 2 or p95 > 1 or forbidden[t:b, [l-1, r]].any():
            continue
        area = np.s_[t:b, l:r]
        writable = (mask[area] | (residual[area] <= 1)) & ~forbidden[area] & supported[l:r]
        fill = tuple(map(int, np.percentile(actual[..., :3][core], 75, axis=0)))
        try:
            stamp = outlined_translation(translation, (r-l, b-t), b-t, font_path, ~writable, compact=True, fill=fill)
        except GameLayoutFitError:
            continue
        patch = window[area].copy()
        erase = mask[area]
        patch[erase] = background[area][erase]
        final = Image.alpha_composite(Image.fromarray(patch), stamp)
        painted = np.asarray(stamp.getchannel("A")) > 0
        remainder = int(np.count_nonzero(erase & ~painted & np.any(np.asarray(final) != background[area], axis=2)))
        if painted.any() and not remainder:
            return (left+l, top+t), final, {"p95": p95, "backgroundErased": 0, "remainingOutline": remainder}
    return None


def compact_outline_caption(source, region, occupied, font_path):
    from scipy import ndimage

    x, y, right, bottom = region["box"]
    text, translation = region.get("text", "").strip(), region["translation"].strip()
    if (not (10 <= bottom-y <= 14 and 36 <= right-x <= 90)
            or not re.fullmatch(r"[\u3040-\u30ff\u3400-\u9fff]{3,16}", text)
            or not re.search(r"[\u3040-\u30ff]", text)
            or not re.fullmatch(r"[\u3400-\u9fff]{2,24}[。！？]?", translation)):
        return None
    left, top, window, forbidden, anchors = panel_column_strip(source, region["box"], occupied)
    actual = window.astype(np.int16)
    rows = np.arange(top, top+len(window))
    printed = np.zeros_like(forbidden)
    printed[y-top:bottom-top, x-left:right-left] = True
    # Only the immediately adjacent pixels can belong to an OCR-clipped rim.
    allowed = np.zeros_like(forbidden)
    allowed[max(0, y-top-2):bottom-top+2, x-left:right-left+2] = True
    for background, supported, training in panel_column_modes(actual, anchors, rows, y, bottom):
        delta = actual-background
        residual = np.max(np.abs(delta), axis=2)
        light = delta[..., :3] @ np.array([.299, .587, .114])
        core = printed & (light >= 18)
        bands = line_bands(core, 3)
        if len(bands) != 1 or not 6 <= bands[0][1]-bands[0][0] <= 13:
            continue
        zones, _ = ndimage.label(residual > 1, structure=np.ones((3, 3), dtype=bool))
        mask = np.isin(zones, np.unique(zones[core]))
        if ((mask & (forbidden | ~allowed | ~supported[None, :])).any()
                or (ndimage.distance_transform_cdt(~core, metric="chessboard")[mask] > 2).any()
                or not (mask & (light < -2)).any()):
            continue
        ys, xs = np.nonzero(mask)
        l, t, r, b = int(xs.min()), int(ys.min()), int(xs.max()+1), int(ys.max()+1)
        if r-l < .7 * (right-x):
            continue
        p95 = panel_column_holdout(residual, anchors, training, rows, y, bottom, (l, t, r, b))
        if p95 is None:
            continue
        area = np.s_[t:b, l:r]
        available = (mask[area] | (residual[area] <= 1)) & ~forbidden[area] & supported[l:r]
        fill = tuple(map(int, np.percentile(actual[..., :3][core], 70, axis=0)))
        try:
            ink = outlined_translation(translation, (r-l, b-t), b-t, font_path, ~available, compact=True, fill=fill)
        except GameLayoutFitError:
            limit = (r-l) // 8
            if 4 <= limit < len(translation):
                return limit
            continue
        clean = np.broadcast_to(background[l:r], window[area].shape)
        patch = window[area].copy()
        erase = mask[area]
        patch[erase] = clean[erase]
        final = Image.alpha_composite(Image.fromarray(patch), ink)
        painted = np.asarray(ink.getchannel("A")) > 0
        remainder = int(np.count_nonzero(erase & ~painted & np.any(np.asarray(final) != clean, axis=2)))
        if not remainder and painted.any():
            return (left+l, top+t), final, {"p95": p95, "backgroundErased": 0, "remainingOutline": remainder}
    return None


def verified_panel_outline(source, region, occupied, font_path, reference, *, dense, diagnostic=None, neighbor_boxes=()):
    patch = shared_outline_patch(source, region, occupied, font_path, reference, diagnostic, neighbor_boxes)
    if patch is not None or not dense:
        return patch, "整行文字与描边排版"
    for repair, label in ((panel_stat_outline, "保留数值的局部标签排版"),
                          (flanked_panel_outline, "同面板底纹补底与原位排版"),
                          (gradient_panel_outline, "渐变面板补底与原位排版")):
        patch = repair(source, region, occupied, font_path)
        if patch is not None:
            return patch, label
    return None, ""


def native_outline_pair(original, profile):
    pair = profile.get("nativeOutlineReference")
    if not pair or max(original.size) > 1024:
        return None
    frames = []
    for key in ("visible", "withoutLabel"):
        with Image.open(io.BytesIO(base64.b64decode(pair[key], validate=True))) as frame:
            if frame.size != original.size:
                return None
            frames.append(np.array(frame.convert("RGBA"), dtype=np.int16))
    visible, clean = frames
    changed = np.any(visible != clean, axis=2)
    yy, xx = np.nonzero(changed)
    if not len(xx):
        return None
    l, t, r, b = int(xx.min()), int(yy.min()), int(xx.max())+1, int(yy.max())+1
    if not (2 <= l < r <= original.width-2 and 2 <= t < b <= original.height-2
            and 4 <= b-t <= 32 and 8 <= r-l <= 160):
        return None
    return pair["label"], (l, t, r, b), visible, clean, changed


def native_outline_label_patch(source, region, pair, font_path):
    from unicodedata import normalize

    label, (l, t, r, b), visible, clean, mask = pair
    number = r"[+\-−]?\d+(?:[.,]\d+)?%?"
    origin = normalize("NFKC", region.get("text", "")).strip()
    translation = normalize("NFKC", region["translation"]).strip()
    match = re.fullmatch(re.escape(label) + rf"(?:\s*({number}))?", origin)
    if not match:
        return None
    if match[1]:
        translated = re.fullmatch(r"(.+?)\s*" + re.escape(match[1]), translation)
        if not translated:
            return None
        translation = translated[1].strip()
    if not re.fullmatch(r"[\u3400-\u9fff]{1,12}", translation):
        return None
    x, y, right, bottom = region["box"]
    if l < x-2 or r > right+2 or np.count_nonzero(mask[y:bottom, x:right]) * 2 < np.count_nonzero(mask):
        return None
    if match[1]:
        # A numeric field needs its original value visibly separated from the label.
        # Verify the white value on both frames so a reference that hides the whole
        # row cannot pass just because its original pixels happen to align.
        tail = source[t:b, r:right, :3].astype(np.int16)
        numeric_ink = (tail.min(axis=2) >= 90) & (np.ptp(tail, axis=2) <= 25)
        if np.count_nonzero(numeric_ink) < 6 or (np.abs(clean[t:b, r:right, :3]-tail)[numeric_ink] > 1).any():
            return None

    difference = np.abs(source.astype(np.int16)-visible).max(axis=2)
    ring = (difference[t:b, l-2:l], difference[t:b, r:r+2],
            difference[t-2:t, l:r], difference[b:b+2, l:r])
    p95 = max(float(np.percentile(edge, 95)) for edge in ring)
    if p95 > 1 or any((edge > 1).any() for edge in ring) or (difference[mask] > 1).any():
        return None
    area = np.s_[t:b, l:r]
    current = source[area]
    background = clean[area]
    residual = np.abs(current.astype(np.int16)-background).max(axis=2)
    erase = mask[area] & (residual > p95)
    if not erase.any() or (current[..., 3] != 255).any() or (background[..., 3] != 255).any():
        return None
    ink = (visible[area][..., :3]-background[..., :3]).max(axis=2) >= 20
    ink &= erase
    if not ink.any():
        return None
    fill = tuple(map(int, np.percentile(current[..., :3][ink], 80, axis=0)))
    allowed = mask[area] | (residual <= p95)
    try:
        stamp = outlined_translation(translation, (r-l, b-t), b-t, font_path, ~allowed, compact=True, fill=fill)
    except GameLayoutFitError:
        return None
    patch = current.copy()
    patch[erase] = background[erase]
    result = Image.alpha_composite(Image.fromarray(patch), stamp)
    visible_old_ink = mask[area] & (np.asarray(stamp.getchannel("A")) == 0)
    remainder = int(np.count_nonzero(visible_old_ink & (np.abs(np.asarray(result)-background).max(axis=2) > p95)))
    if remainder:
        return None
    return (l, t), result, {"p95": p95, "backgroundErased": 0, "remainingOutline": remainder,
                            "method": "native_label_reference", "erasedPixels": int(erase.sum())}


def automatic_layout(original, regions, profile, font_path):
    if profile.get("outlineRetry"):
        return retry_outline_layout(original, regions, profile, font_path)
    name = profile.get("assetName", "")
    image_kind = game_image_kind(original, name)
    if image_kind == "logo":
        return automatic_logo_layout(original, regions, profile.get("protectBoxes", []), font_path)
    if image_kind == "background" and game_logo_asset(name) and len(regions) == 1:
        caption = flat_logo_caption(original, regions[0], font_path)
        if caption is not None:
            return caption
    source = np.asarray(original)
    peers = []
    for encoded in profile.get("referenceImages", [])[:7]:
        with Image.open(io.BytesIO(base64.b64decode(encoded, validate=True))) as image:
            if image.size == original.size:
                peers.append(np.array(image.convert("RGBA")))
    translations = profile.get("annotationTranslations", {})
    requests, patches, modes = [], [], []
    native_pair = native_outline_pair(original, profile)
    native_checks = {}
    rendered_boxes = [None] * len(regions)
    original_boxes = [region["box"] for region in regions]
    protected_boxes = profile.get("protectBoxes", [])
    occupied = [*original_boxes, *protected_boxes]
    dense_panel = len(regions) >= 4 and max(original.size) <= 1024 and image_kind == "background"
    outline_dense = dense_panel and sum(bottom - top <= 14 for _, top, _, bottom in original_boxes) >= 8
    outline_rows = {index for index, box in enumerate(original_boxes)
                    if not regions[index].get("manualWorkflow") and shared_outline_status_row(name, source, box)}
    for index, region in enumerate(regions):
        if region.get("manualWorkflow"):
            continue
        box = region["box"]
        related = family_annotation(source, peers, box) if len(peers) >= 2 and np.mean(source[:, :, 3] < 16) > .18 else None
        text = region["translation"].strip()
        origin_text = region.get("text", "").strip()
        if text == origin_text or (outline_dense and same_panel_stat_text(origin_text, text)):
            rendered_boxes[index] = box
            modes.append("保留原字")
            continue
        if native_pair:
            candidate = native_outline_label_patch(source, region, native_pair, font_path)
            if candidate is not None:
                origin, patch, proof = candidate
                patches.append((index, origin, patch, "原生底图局部标签排版"))
                native_checks[index] = proof
                continue
        if index in outline_rows:
            continue
        if related:
            (left, top, right, bottom), height = related
            label = re.match(r"^[A-Z][A-Z0-9 ]{1,14}\s*[-‐‑–—−]\s*(.+)$", region.get("text", "").strip())
            if label and str(index) not in translations:
                requests.append({"index": index, "source": label[1]})
                continue
            text = translations.get(str(index), text).lstrip(" -‐‑–—−")
            try:
                layer = outlined_translation("- " + text, (right - left, bottom - top), height, font_path)
            except GameLayoutFitError:
                continue
            patches.append((index, (left, top), layer, "透明说明排字"))
            continue
        control = compact_control_label(source, region, font_path)
        if control:
            patches.append((index, *control, "原像素控件文字排版"))
            continue
        bright = bright_control_label(source, region, occupied[:index] + occupied[index + 1:], font_path)
        if bright:
            patches.append((index, *bright, "深色界面高对比字标排版"))
            continue
        repaired = paint_opaque_label(opaque_label(source, box), text, font_path)
        if repaired is not None:
            patches.append((index, *repaired))
            continue
        outlined = outlined_panel_label(source, region, font_path)
        if outlined:
            patches.append((index, *outlined, "文字蒙版补底与排字"))
        elif len(regions) == 1:
            recovered = recover_opaque_label(source, box, text, font_path)
            if recovered is not None:
                patches.append((index, recovered[0], recovered[1], "文字定位校正与排字"))
        elif dense_panel:
            panel = multiline_panel_patch(source, region, occupied, font_path)
            if panel:
                patches.append((index, *panel, "面板渐变补底与双行排字"))
    if requests:
        return {"annotations": requests}
    output = source.copy()

    def apply_local_patch(index, origin, patch, mode):
        x, y = origin
        selection = (slice(y, y + patch.height), slice(x, x + patch.width))
        pixels = np.asarray(patch)
        original_pixels, output_pixels = source[selection], output[selection]
        changed = np.any(pixels != original_pixels, axis=2)
        if np.any(changed & np.any(output_pixels != original_pixels, axis=2)):
            return
        # A local edit may extend past its own OCR box, but it must leave every other box intact.
        for other, (left, top, right, bottom) in enumerate(occupied):
            if other == index:
                continue
            a, b = max(0, left - x), max(0, top - y)
            c, d = min(patch.width, right - x), min(patch.height, bottom - y)
            if a < c and b < d:
                overlap = changed[b:d, a:c]
                if not overlap.any():
                    continue
                original_top, original_bottom = original_boxes[index][1], original_boxes[index][3]
                if mode == "深色界面高对比字标排版" and (original_bottom <= top or bottom <= original_top):
                    continue
                # A loose subtitle box can overlap the banner's black alpha shadow.
                # Keep those pixels verbatim while still applying the title above them.
                if (mode != "渐变横幅修补与排字"
                        or np.any(original_pixels[b:d, a:c, :3][overlap])
                        or np.any(pixels[b:d, a:c, :3][overlap])):
                    break
                overlap[:] = False
                if not changed.any():
                    return
        else:
            output_pixels[changed] = pixels[changed]
            ys, xs = np.nonzero(changed)
            bounds = [x + xs.min(), y + ys.min(), x + xs.max() + 1, y + ys.max() + 1] if len(xs) else original_boxes[index]
            rendered_boxes[index] = [int(coordinate) for coordinate in bounds]
            modes.append(mode)

    outline_checks = []
    for index, origin, patch, mode in patches:
        apply_local_patch(index, origin, patch, mode)
        if index in native_checks and rendered_boxes[index] is not None:
            outline_checks.append({"index": index, **native_checks[index]})
    if dense_panel:
        if grouped_panel_layout(source, output, regions, original_boxes, rendered_boxes, protected_boxes, font_path):
            modes.append("联合补底与原位排字")
        if adjacent_panel_lines(source, output, regions, occupied, rendered_boxes, font_path):
            modes.append("相邻双行联合补底与排字")
    if len(regions) > 1:
        # Keep the complete lines already fitted together, then try the remaining labels.
        for index, region in enumerate(regions):
            if rendered_boxes[index] is not None or region.get("manualWorkflow") or index in outline_rows:
                continue
            recovered = recover_opaque_label(source, region["box"], region["translation"].strip(), font_path)
            if recovered is not None:
                origin, patch, _ = recovered
                apply_local_patch(index, origin, patch, "文字定位校正与排字")
            if rendered_boxes[index] is None:
                bright = bright_control_label(source, region, occupied[:index] + occupied[index + 1:], font_path, min_clip=0)
                if bright:
                    apply_local_patch(index, *bright, "深色界面高对比字标排版")
    if dense_panel:
        for index, region in enumerate(regions):
            if rendered_boxes[index] is not None or region.get("manualWorkflow"):
                continue
            patch = colored_panel_patch(source, region, occupied[:index] + occupied[index + 1:], font_path)
            if patch is not None:
                apply_local_patch(index, *patch, "彩色面板文字排版")
    if outline_dense:
        outline_rows.update(index for index, region in enumerate(regions) if not region.get("manualWorkflow"))
    reference = read_outline_reference(original, profile) if outline_rows else None
    outline_rejections = {}
    compact_captions = []
    if outline_dense:
        for first, second in adjacent_panel_pairs(regions, rendered_boxes):
            guarded = [box for index, box in enumerate(occupied) if index not in (first, second)]
            candidate = connected_panel_outline(source, regions[first], regions[second], guarded, font_path)
            if candidate is None:
                continue
            (x, y), patch, split, check = candidate
            view = np.s_[y:y+patch.height, x:x+patch.width]
            pixels = np.asarray(patch)
            changed = np.any(pixels != source[view], axis=2)
            if (not changed[:split].any() or not changed[split:].any()
                    or (changed & np.any(output[view] != source[view], axis=2)).any()):
                continue
            for index, mask, top in ((first, changed[:split], y), (second, changed[split:], y+split)):
                rows, cols = np.nonzero(mask)
                rendered_boxes[index] = [int(x+cols.min()), int(top+rows.min()), int(x+cols.max()+1), int(top+rows.max()+1)]
                outline_checks.append({"index": index, **check})
            output[view][changed] = pixels[changed]
            modes.append("相连描边联合补底与分行排字")
    for index in sorted(outline_rows):
        if rendered_boxes[index] is not None:
            continue
        neighbors = occupied[:index] + occupied[index+1:]
        diagnostic = {"p95": None, "eraseRatio": None, "misErasedPixels": None, "guardedOverlapPixels": None,
                      "adjacentTextOverlapPixels": None, "unclassifiedContinuationPixels": None, "remainingOutlinePixels": None}
        candidate, method = verified_panel_outline(source, regions[index], neighbors, font_path, reference, dense=outline_dense,
                                                    diagnostic=diagnostic, neighbor_boxes=original_boxes[:index] + original_boxes[index+1:])
        outline_rejections[index] = diagnostic
        if candidate is None and outline_dense and profile.get("allowCompactOutline"):
            candidate = compact_outline_caption(source, regions[index], neighbors, font_path)
            method = "原位短译排版"
            if isinstance(candidate, int):
                compact_captions.append({"index": index, "limit": candidate})
                continue
        if candidate is not None:
            origin, patch, check = candidate
            apply_local_patch(index, origin, patch, method)
            if rendered_boxes[index] is not None:
                outline_checks.append({"index": index, **check})
    retained_outline = [index for index in sorted(outline_rows) if rendered_boxes[index] is None]
    retained = [index for index, region in enumerate(regions)
                if rendered_boxes[index] is None and index not in outline_rows and not region.get("manualWorkflow")
                and transparent_box_needs_local_layout(source[:, :, 3], region["box"])]
    result = {"retainedTransparentIndices": retained} if retained else {}
    if retained_outline:
        result["retainedOutlineIndices"] = retained_outline
        result["outlineRejections"] = [{"index": index, **outline_rejections[index]} for index in retained_outline]
    if outline_checks:
        result["outlineRepairs"] = outline_checks
    if compact_captions:
        result["compactCaptions"] = compact_captions
    handled = sum(box is not None for box in rendered_boxes)
    if handled:
        result.update(methods=modes, renderedBoxes=rendered_boxes)
        pixels_unchanged = handled + len(retained) + len(retained_outline) == len(regions) and np.array_equal(output, source)
        if not pixels_unchanged:
            result["image"] = base64.b64encode(png(Image.fromarray(output))).decode("ascii")
        elif not retained and not retained_outline:
            result["unchanged"] = True
    return result


def opaque_draft_fill(rgb, ink, background, dominant):
    from scipy import ndimage

    weights = np.array([.299, .587, .114])
    background_light = background @ weights
    dominant_delta = dominant @ weights - background_light
    delta = rgb @ weights - background_light
    stronger = ink & (delta * dominant_delta < 0) & (np.abs(delta) >= max(55, 1.85 * abs(dominant_delta)))
    if stronger.sum() < max(4, .12 * ink.sum()):
        return dominant
    # A more contrasting color must border the apparent outline to count as lettering.
    border = ndimage.binary_dilation(ink & (delta * dominant_delta > 0), np.ones((3, 3), dtype=bool), iterations=2)
    nearby = stronger & border
    if nearby.sum() < max(4, .12 * ink.sum()):
        return dominant
    colors, counts = np.unique(rgb[nearby], axis=0, return_counts=True)
    return colors[counts.argmax()]


def program_layer(crop, translation, font_path, protected, writing_mode="auto"):
    from PIL import ImageDraw, ImageFont
    rgba = np.asarray(crop)
    transparent = rgba[:, :, 3].min() < 255
    if transparent:
        ink = (rgba[:,:,3] > 48) & ~protected
        base = Image.new("RGBA", crop.size)
    else:
        edge = np.concatenate((rgba[0], rgba[-1], rgba[:,0], rgba[:,-1]))
        background = np.median(edge,axis=0).astype(np.uint8)
        ink = np.max(np.abs(rgba[:,:,:3].astype(float)-background[:3]),axis=2)>35
        base = Image.new("RGBA",crop.size,tuple(map(int,background)))
    ys,xs = np.nonzero(ink)
    if len(xs) < 2:
        raise InsufficientInk("选区没有足够的可见笔画，请调整范围")
    coords = np.column_stack((xs,ys))
    vals,vecs = np.linalg.eigh(np.cov(coords.T))
    axis = vecs[:,-1] if vals[-1] > 1.35*vals[0] else np.array([1.,0.])
    if axis[0] < 0: axis = -axis
    normal = np.array([-axis[1],axis[0]])
    along, across = coords @ axis, coords @ normal
    center = axis*(along.min()+along.max())/2 + normal*(across.min()+across.max())/2
    colors, counts = np.unique(rgba[ys, xs, :3], axis=0, return_counts=True)
    fill = colors[counts.argmax()]
    if not transparent:
        fill = opaque_draft_fill(rgba[:, :, :3], ink, background[:3], fill)
    color = tuple(map(int, fill)) + (255,)
    font=ImageFont.truetype(font_for_lettering(font_path, translation), 128)
    vertical, rotation = lettering_orientation(axis, writing_mode)
    text = "\n".join(ch for ch in translation.strip() if ch != "\n") if vertical else translation.strip()
    draw=ImageDraw.Draw(Image.new("L",(1,1)))
    bounds=draw.multiline_textbbox((0,0),text,font=font,align="center")
    stamp=Image.new("RGBA",(max(1,int(np.ceil(bounds[2]-bounds[0]))),max(1,int(np.ceil(bounds[3]-bounds[1])))))
    ImageDraw.Draw(stamp).multiline_text((-bounds[0],-bounds[1]),text,font=font,fill=color,align="center")
    length, width = np.ptp(along)+1, np.ptp(across)+1
    scale = min(width/stamp.width,length/stamp.height) if vertical else min(length/stamp.width,width/stamp.height)
    stamp=stamp.resize((max(1,round(stamp.width*scale*3)),max(1,round(stamp.height*scale*3))),Image.Resampling.LANCZOS)
    stamp=stamp.rotate(rotation,expand=True,resample=Image.Resampling.BICUBIC)
    stamp=stamp.resize((max(1,round(stamp.width/3)),max(1,round(stamp.height/3))),Image.Resampling.LANCZOS)
    # Keep the new text clear of protected ornaments, including their transparent counters.
    original_stamp = stamp
    for factor in (1, .92, .84, .76, .68, .60, .52, .44, .36):
        stamp = original_stamp.resize((max(1, round(original_stamp.width*factor)), max(1, round(original_stamp.height*factor))), Image.Resampling.LANCZOS)
        placed = False
        for offset in (0, 2, -2, 4, -4, 6, -6, 8, -8, 12, -12):
            xy = center + normal * offset
            pos = (round(xy[0]-stamp.width/2), round(xy[1]-stamp.height/2))
            if pos[0] < 0 or pos[1] < 0 or pos[0]+stamp.width > crop.width or pos[1]+stamp.height > crop.height:
                continue
            footprint = Image.new("L",crop.size)
            footprint.paste(stamp.getchannel("A"),pos)
            if not np.any((np.asarray(footprint)>12) & protected):
                placed = True
                break
        if placed:
            break
    else:
        raise ValueError("选区空间不足，无法避开装饰，请调整选区")
    lettering = Image.new("RGBA", crop.size)
    lettering.alpha_composite(stamp,pos)
    base.alpha_composite(lettering)
    base.paste(crop,(0,0),Image.fromarray(protected))
    return base, lettering


def game_logo_asset(name):
    return any(word in name.lower().replace("_", "") for word in ("logo", "title", "wordmark"))


def game_image_kind(original, name):
    alpha = np.asarray(original)[:, :, 3]
    clear_ratio = np.mean(alpha < 16)
    if clear_ratio < .10:
        return "background"
    if game_logo_asset(name):
        return "logo"
    return "lettering" if np.mean(alpha > 40) < .06 else "background"


def transparent_ocr_sheet(original, name):
    from scipy import ndimage

    if game_image_kind(original, name) != "lettering":
        return {"regions": []}
    alpha = np.asarray(original)[:, :, 3]
    ink = alpha > 40
    padding = max(4, min(15, round(max(original.size) / 80)))
    components, _ = ndimage.label(ndimage.maximum_filter(ink, size=padding * 2 + 1))
    tiles = []
    for index, bounds in enumerate(ndimage.find_objects(components), 1):
        if bounds is None:
            continue
        y, x = bounds
        mask = (components[bounds] == index) & ink[bounds]
        ys, xs = np.nonzero(mask)
        if len(xs) < 12:
            continue
        left, top = x.start + int(xs.min()), y.start + int(ys.min())
        right, bottom = x.start + int(xs.max()) + 1, y.start + int(ys.max()) + 1
        box = (max(0, left-5), max(0, top-5), min(original.width, right+5), min(original.height, bottom+5))
        selection = (slice(box[1],box[3]),slice(box[0],box[2]))
        tile = np.array(original.crop(box))
        tile[:, :, 3][components[selection] != index] = 0
        angle = 0.
        # Removing ink from OCR input is irreversible; require a close shape match.
        ornaments = ink_components(Image.fromarray(tile), min_shape_iou=.60)
        gy,gx = np.nonzero((tile[:,:,3]>40)&~ornaments)
        vals, axes = np.linalg.eigh(np.cov(np.column_stack((gx,gy)).T)) if len(gx)>=2 else (np.zeros(2),np.eye(2))
        if vals[-1] > 1.5 * vals[0]:
            axis = axes[:, -1] * (-1 if axes[0,-1] < 0 else 1)
            tilt = np.degrees(np.arctan2(axis[1],axis[0]))
            if 11 <= abs(tilt) <= 76:
                angle = float(tilt)
        tile[:,:,3][ornaments]=0
        if not np.any(tile[:,:,3]>40):
            continue
        enlarged = Image.fromarray(tile).resize((tile.shape[1]*4,tile.shape[0]*4),Image.Resampling.NEAREST).rotate(angle,expand=True)
        enlarged = enlarged.crop(enlarged.getchannel("A").getbbox())
        enlarged.thumbnail((480,224),Image.Resampling.LANCZOS)
        tiles.append((box, angle, enlarged))
    return numbered_ocr_sheet(tiles, "lettering")


def numbered_ocr_sheet(tiles, kind):
    from PIL import ImageDraw

    if not 1 <= len(tiles) <= 10:
        return {"regions": []}
    tiles.sort(key=lambda entry: (entry[0][1],entry[0][0]))
    rows = [(i+1,box,angle,tile) for i,(box,angle,tile) in enumerate(tiles)]
    row_height = max(tile.height for _,_,_,tile in rows) + 35
    column_width = max(tile.width for _,_,_,tile in rows) + 20
    columns = 1 if len(rows) == 1 else 2
    sheet = Image.new("RGBA",(columns*column_width,((len(rows)+columns-1)//columns)*row_height),"#545464")
    draw = ImageDraw.Draw(sheet)
    regions = []
    for number,box,angle,tile in rows:
        x = ((number-1)%columns)*column_width + 9
        y = ((number-1)//columns)*row_height
        draw.text((x,y+4),f"[{number}]",fill="white")
        sheet.alpha_composite(tile,(x,y+23))
        regions.append({"box":box,"angle":round(angle,1),"tile":[x-5,y,x+tile.width+5,y+tile.height+26]})
    return {"kind": kind, "image": base64.b64encode(png(sheet)).decode("ascii"),"regions":regions}


def annotated_ocr_sheet(original, encoded_background):
    from scipy import ndimage

    pixels = np.asarray(original)
    background = matching_game_background(pixels,encoded_background,[])
    if background is None:
        return {"regions": []}
    delta = np.max(np.abs(pixels[:,:,:3].astype(np.int16)-background[:,:,:3]),axis=2) > 9
    rgb = pixels[:,:,:3]
    white = delta & (rgb.min(axis=2)>=187) & (np.ptp(rgb,axis=2)<45)
    scale = max(.55, min(2.,original.width / 1366))
    groups, _ = ndimage.label(ndimage.maximum_filter(white,size=(3, max(9,round(21*scale)|1))))
    tiles=[]
    for index,bounds in enumerate(ndimage.find_objects(groups),1):
        if bounds is None:
            continue
        y,x=bounds
        text = white[bounds] & (groups[bounds]==index)
        ys,xs=np.where(text)
        if not xs.size:
            continue
        w,h=np.ptp(xs)+1,np.ptp(ys)+1
        if w<42*scale or h<8*scale or h>300*scale or w/h<.8 or text.sum()/(w*h)<.14:
            continue
        dense = text.sum(axis=1) >= max(6,min(32,round(w*.08)))
        rows = np.where(dense[:-2] & dense[1:-1] & dense[2:])[0]
        if not rows.size:
            continue
        kept=(ys>=rows[0])&(ys<=rows[-1]+2)
        if not kept.any(): continue
        pad=max(3,round(5*scale))
        box=(max(0,x.start+int(xs[kept].min())-pad),max(0,y.start+int(ys[kept].min())-pad),
             min(original.width,x.start+int(xs[kept].max())+pad+1),min(original.height,y.start+int(ys[kept].max())+pad+1))
        x0,y0,x1,y1=box
        note=np.array(original.crop(box))
        note[:,:,3]=np.where(delta[y0:y1,x0:x1],255,0)
        tile=Image.fromarray(note)
        zoom=min(1.45,620/tile.width,280/tile.height)
        tile=tile.resize((max(1,round(tile.width*zoom)),max(1,round(tile.height*zoom))),Image.Resampling.LANCZOS)
        tiles.append((box,0.,tile))
    if len(tiles)<2:
        return {"regions":[]}
    result=numbered_ocr_sheet(tiles,"annotated")
    if result.get("image"):
        # OCR on the base reads the original headings and button labels, without the annotations.
        result["contextImage"]=base64.b64encode(png(Image.fromarray(background))).decode("ascii")
    return result


def matching_game_background(original_pixels, encoded, regions):
    if not encoded:
        return None
    with Image.open(io.BytesIO(base64.b64decode(encoded,validate=True))) as image:
        candidate = np.asarray(image.convert("RGBA"))
    if candidate.shape != original_pixels.shape:
        emit("status","已找到同名底图，但尺寸不一致，改为局部修补")
        return None
    outside = np.ones(original_pixels.shape[:2],dtype=bool)
    for region in regions:
        x,y,r,b = region["box"]
        outside[y:b,x:r] = False
    difference = np.max(np.abs(original_pixels.astype(np.int16)-candidate),axis=2)
    agreement = (difference[outside] <= 6).mean() if outside.any() else 0.
    emit("status",f"底图校验 · 文字范围外相似像素 {agreement:.1%}")
    return candidate if agreement >= .82 else None


def repair_game_region(patch, reference, heading=False):
    import cv2
    from scipy import ndimage

    rgb = patch[:, :, :3].astype(np.float32)
    if reference is not None:
        changed = np.any(patch != reference, axis=2)
        patch[changed] = reference[changed]
        return changed, True
    size = 15 if heading else 7
    local = ndimage.median_filter(rgb,size=(size,size,1))
    contrast = np.max(np.abs(rgb-local),axis=2)
    changed = ndimage.binary_dilation(contrast > 32,iterations=2 if heading else 1)
    if heading:
        changed = ndimage.binary_fill_holes(changed)
    if not changed.any() or changed.all():
        return changed & False, False
    # Inpainting follows the neighbouring colour gradients. Only publish masked pixels.
    restored = cv2.inpaint(np.ascontiguousarray(patch[:, :, :3]), changed.astype(np.uint8) * 255, 3, cv2.INPAINT_NS)
    patch[:, :, :3][changed] = restored[changed]
    return changed, False


def game_ink(pixels, logo=False):
    if not pixels.size:
        return (40,25,40)
    values = pixels[:, :3].astype(np.int16)
    vivid = (np.ptp(values,axis=1)>65) & (values.max(axis=1)>165)
    if vivid.mean() >= .18:
        return tuple(np.median(values[vivid],axis=0).astype(int))
    if not logo:
        return tuple(np.median(values, axis=0).astype(int))
    return (220,225,236) if logo else (40,25,40)


def repair_bright_panel_label(source, background, result, box):
    from scipy import ndimage

    x, y, right, bottom = box
    height = max(12, bottom - y)
    left, top = max(0, x-height), max(0, y-height)
    px1, py1 = min(source.shape[1], right+round(.8*height)), min(source.shape[0], bottom+height)
    roi = source[top:py1, left:px1, :3].astype(np.int16)
    red, green, blue = np.moveaxis(roi, 2, 0)
    unchanged = np.max(np.abs(roi-background[top:py1, left:px1, :3]), axis=2) <= 5
    ink = (red>=215) & (blue>=170) & (red-green>=85) & (blue-green>=68) & unchanged
    anchor = ink[:,max(0,x-left-height//6):right-left+height//6]
    edges = np.flatnonzero(np.diff(np.r_[False, anchor.sum(axis=1)>=6, False]))
    bands = [(start, stop) for start, stop in edges.reshape(-1, 2) if stop-start >= max(8, height//3)]
    if not bands:
        return None
    start, stop = min(bands, key=lambda band: abs((band[0]+band[1])/2+top-(y+bottom)/2))
    counts = ink[start:stop].sum(axis=0)
    columns = np.flatnonzero(counts>=3)
    groups = np.split(columns,np.flatnonzero(np.diff(columns)>max(10,height//4))+1)
    columns = max(groups,key=lambda group: counts[group].sum())
    if counts[columns].sum() < 40 or columns[-1]-columns[0] > 2*(right-x+height):
        return None
    x0, y0 = int(left+columns.min()-4), int(top+start-4)
    x1, y1 = int(left+columns.max()+5), int(top+stop+4)
    if not (0 <= x0 < x1 < source.shape[1] and 0 <= y0 < y1 < source.shape[0]):
        return None
    lx, ly = max(0, x0-5), max(0, y0-5)
    patch = result[ly:y1+5, lx:x1+5]
    text = np.zeros(patch.shape[:2], dtype=bool)
    text[y0-ly:y1-ly, x0-lx:x1-lx] = True
    nearest = ndimage.distance_transform_edt(text, return_distances=False, return_indices=True)
    restored = ndimage.gaussian_filter(patch[tuple(nearest)].astype(np.float32), sigma=(1,1,0))
    patch[text] = np.rint(restored[text]).astype(np.uint8)
    ink_slice = (slice(start,stop),slice(columns[0],columns[-1]+1))
    return (x0, y0, x1, y1), game_ink(roi[ink_slice][ink[ink_slice]])


def game_reference_font_size(mask, height, source_text):
    from scipy import ndimage

    labels, _ = ndimage.label(mask)
    heights = [area[0].stop - area[0].start for area in ndimage.find_objects(labels)
               if area and area[0].stop - area[0].start >= max(3, height * .12)
               and area[1].stop - area[1].start <= height * 4]
    source_lines = max(1, len(source_text.splitlines()))
    return max(8, round(min(height / source_lines, np.median(heights) * 1.15 if heights else height / source_lines)))


def game_layout_parts(paragraph):
    import unicodedata

    def word_character(char):
        return char.isalnum() and (char.isascii() or unicodedata.name(char, "").startswith("LATIN "))

    index = 0
    while index < len(paragraph):
        start = index
        first = paragraph[index]
        index += 1
        if word_character(first):
            while index < len(paragraph):
                char = paragraph[index]
                if not (word_character(char) or unicodedata.category(char).startswith("M") or
                        (char in "'’.-" and index + 1 < len(paragraph) and word_character(paragraph[index + 1]))):
                    break
                index += 1
        elif first.isspace():
            while index < len(paragraph) and paragraph[index].isspace():
                index += 1
        yield paragraph[start:index]


def game_wrap_lines(translation, font, width):
    lines = []
    closing = "，。！？、：；,.!?;:）)]】」』"
    opening = "（([【「『"
    for paragraph in translation.split("\n"):
        line = ""
        for part in game_layout_parts(paragraph):
            if line and font.getlength(line + part) > width and part[0] not in closing:
                if line[-1] in opening:
                    carry = line[-1]
                    line = line[:-1]
                else:
                    carry = ""
                if line:
                    lines.append(line)
                line = carry
            line += part
        lines.append(line)
    return lines


class GameLayoutFitError(ValueError):
    pass


def game_layout_plan(translation, size, font_path, logo=False, heading=False, source_size=None, compact=False):
    from PIL import ImageFont

    w, h = size
    initial = max(8, min(140, round(source_size if source_size is not None else h - 3)))
    native_small = source_size is not None and source_size <= 10
    minimum = 6 if logo else max(8, round(initial * .75))
    if compact and not logo:
        # Already compact source labels may use their native pixel height. Larger lettering
        # has more room to shrink while remaining readable in the original image.
        minimum = max(6 if native_small else 8, round(initial * (.5 if initial >= 28 else .6)))
    inset = 1 if compact else 2
    vertical_space = h if compact else h - 2
    for fsize in range(initial, minimum - 1, -1):
        font = ImageFont.truetype(font_path, fsize)
        stroke = max(1, round(fsize * (.08 if logo else .04))) if logo or heading else 0
        lines = game_wrap_lines(translation, font, w - 2 * stroke - 2 * inset)
        boxes = [font.getbbox(line or " ", stroke_width=stroke) for line in lines]
        line_step = round(fsize * (1 if compact else 1.2))
        if compact:
            line_step = max(line_step, max((first[3] - second[1] for first, second in zip(boxes, boxes[1:])), default=0))
        top = min(box[1] for box in boxes)
        bottom = max(index * line_step + box[3] for index, box in enumerate(boxes))
        widths = [font.getlength(line) + 2 * stroke for line in lines]
        if max(widths) <= w - 2 * inset and bottom - top <= vertical_space:
            return {"font": font, "size": fsize, "stroke": stroke, "lines": lines,
                    "line_step": line_step, "top": top, "height": bottom - top, "inset": inset}
    raise GameLayoutFitError(f"译文无法以可读字号放入区域（{w} × {h} 像素），请扩大选区或使用较短的译文")


def game_layout_stamp(translation, size, font_path, color, logo=False, heading=False, centered=False, source_size=None, compact=False,
                      preserve_lines=False):
    from PIL import ImageDraw, ImageFont, ImageFilter

    w,h=size
    stamp=Image.new("RGBA",size)
    draw=ImageDraw.Draw(stamp)
    font_path = font_for_lettering(font_path, translation if logo else translation.replace("♡", ""))
    plan = game_layout_plan(translation, size, font_path, logo, heading, source_size, compact)
    font, fsize, stroke, lines = (plan[key] for key in ("font", "size", "stroke", "lines"))
    if preserve_lines and lines != translation.splitlines():
        raise GameLayoutFitError("译文放不进原有行数")
    text = "\n".join(lines)
    bounds=draw.multiline_textbbox((0,0),text,font=font,stroke_width=stroke,spacing=0)
    x=2*stroke-bounds[0] if heading else (w-bounds[2]-bounds[0])/2 if logo or centered else stroke-bounds[0]
    y=(h-bounds[3]-bounds[1])/2
    if logo:
        mask=Image.new("L",size)
        ImageDraw.Draw(mask).multiline_text((x,y),text,font=font,fill=255,spacing=0)
        halo=Image.new("RGBA",size,"#9f26df");halo.putalpha(mask.filter(ImageFilter.MaxFilter(stroke*2+1)).filter(ImageFilter.GaussianBlur(stroke)))
        stamp.alpha_composite(halo)
        draw.multiline_text((x,y),text,font=font,fill=color+ (255,),stroke_width=stroke,stroke_fill="#301239",spacing=0)
        gradient=np.empty((h,w,4),dtype=np.uint8)
        gradient[:,:,:3]=np.rint(np.asarray(color)[None,None,:]+(255-np.asarray(color)[None,None,:])*np.linspace(.75,0,h)[:,None,None]).astype(np.uint8)
        gradient[:,:,3]=np.asarray(mask)
        stamp.alpha_composite(Image.fromarray(gradient))
    else:
        outline="#fffaff" if max(color)-min(color)>55 or max(color)<130 else "#292130"
        y = (h - plan["height"]) / 2 - plan["top"]
        for row,line in enumerate(lines):
            x = (w - font.getlength(line)) / 2 if heading or centered else stroke + plan["inset"]
            edge=x
            parts=line.split("♡")
            for part_i,part in enumerate(parts):
                draw.text((edge,y+row*plan["line_step"]),part,font=font,fill=color+(255,),stroke_width=stroke,stroke_fill=outline)
                edge+=font.getlength(part)
                if part_i<len(parts)-1:
                    symbol=ImageFont.truetype(str(Path(font_path).with_name("seguisym.ttf")),fsize)
                    draw.text((edge,y+row*plan["line_step"]),"♡",font=symbol,fill=color+(255,),stroke_width=stroke,stroke_fill=outline)
                    edge+=symbol.getlength("♡")
    return stamp


def game_logo_stamp(translation, size, font_path, color):
    from PIL import ImageFilter

    width, height = size
    inset = min(max(8, round(height*.14)), min(width,height)//3)
    inner = game_layout_stamp(translation, (width-2*inset, height-2*inset), font_path, color, True)
    halo_mask = Image.new("L", size)
    halo_mask.paste(inner.getchannel("A"), (inset,inset))
    stamp = Image.new("RGBA", size, "#9f26df")
    stamp.putalpha(halo_mask.filter(ImageFilter.GaussianBlur(max(2,inset//3))).point(lambda value: round(value*.55)))
    stamp.alpha_composite(inner, (inset,inset))
    return stamp


def feather_game_logo(source, result, erase, protected):
    from scipy import ndimage

    height, width = erase.shape
    falloff = max(4,min(12,round(min(width,height)*.015)))
    strength = np.minimum(ndimage.distance_transform_edt(~erase)/falloff,1)
    keep = np.zeros(erase.shape, dtype=np.float32)
    pad = falloff-2
    for x,y,right,bottom in protected:
        left,top = max(0,x-pad),max(0,y-pad)
        right,bottom = min(width,right+pad),min(height,bottom+pad)
        if min(right-left,bottom-top) <= 0:
            continue
        dx = np.minimum(np.arange(1,right-left+1),np.arange(right-left,0,-1))
        dy = np.minimum(np.arange(1,bottom-top+1),np.arange(bottom-top,0,-1))
        area = keep[top:bottom,left:right]
        np.maximum(area,np.minimum(np.minimum(dx[None,:],dy[:,None])/pad,1),out=area)
    result[:,:,3] = np.rint(source[:,:,3]*np.maximum(strength,keep)).astype(np.uint8)
    return Image.fromarray(np.rint(keep*(source[:,:,3]>12)*255).astype(np.uint8))



def logo_facet_lines(patch, donors, missing):
    from scipy import ndimage

    rgb=patch[:,:,:3].astype(np.float32)
    light=rgb@np.array([.24,.62,.14],np.float32)
    gy=ndimage.sobel(light,axis=0)
    gx=ndimage.sobel(light,axis=1)
    strength=np.hypot(gx,gy)
    safe=ndimage.binary_erosion(donors,iterations=2)
    edges=safe&(strength>=100)&(ndimage.distance_transform_edt(~missing)<min(patch.shape[:2])*.33)
    y,x=np.where(edges)
    if len(x)<28:
        return []
    ny,nx=patch.shape[:2]
    angles=np.arange(0,np.pi,np.pi/72)
    normals=np.column_stack((np.cos(angles),np.sin(angles)))
    radius=int(np.ceil(np.hypot(nx,ny)))
    scores=np.zeros((len(angles),2*radius+1),dtype=np.int32)
    for i,(a,b) in enumerate(normals):
        aligned=np.abs(a*gx[y,x]+b*gy[y,x])>=strength[y,x]*.94
        bins=np.rint(a*x[aligned]+b*y[aligned]).astype(int)+radius
        scores[i]=np.bincount(bins,minlength=scores.shape[1])
    peaks=(scores==ndimage.maximum_filter(scores,size=(5,7)))&(scores>=9)
    indexes=np.argwhere(peaks)
    iy,ix=np.where(missing)
    lines=[]
    for angle,bin_index in sorted(indexes,key=lambda pair:-scores[tuple(pair)])[:55]:
        a,b=normals[angle]
        r=bin_index-radius
        aligned=np.abs(a*gx[y,x]+b*gy[y,x])>=strength[y,x]*.9
        along=-b*x+a*y
        close=aligned&(np.abs(a*x+b*y-r)<=2)
        swept=-b*ix+a*iy
        crossing=np.abs(a*ix+b*iy-r)<=1.5
        if close.sum()<14 or crossing.sum()<12:
            continue
        runs=np.unique(np.rint(swept[crossing]).astype(int))
        for extension in np.split(runs,np.flatnonzero(np.diff(runs)>1)+1):
            if extension.size<12:
                continue
            lo,hi=extension[0],extension[-1]
            length=hi-lo
            reach=min(65,max(24,length*1.55))
            near=along[close]
            before=near[(near>=lo-reach)&(near<lo)]
            after=near[(near>hi)&(near<=hi+reach)]
            attached=lambda support,end: support.size>=10 and np.ptp(support)>=10 and np.min(np.abs(support-end))<=13
            left,right=attached(before,lo),attached(after,hi)
            if not (left and right or left and np.ptp(before)>=.9*length or right and np.ptp(after)>=.9*length):
                continue
            if any(abs(a*c+b*d)>.992 and abs(r-(a*c+b*d)*s)<7 and lo<=end+16 and start<=hi+16
                   for c,d,s,start,end in lines):
                continue
            lines.append((a,b,r,lo,hi))
            if len(lines)>=5:
                return lines
    return lines


def fill_logo_planes(patch, donors, missing):
    from scipy import ndimage
    from scipy.spatial import cKDTree

    # Only extrapolate edges supported by visible pixels. Pixels on each side borrow
    # separate donors, so a fold does not inherit the colour of its adjacent facet.
    lines=logo_facet_lines(patch,donors,missing)
    y,x=np.indices(missing.shape,dtype=np.float32)
    groups=np.zeros(missing.shape,np.uint8)
    for bit,(a,b,r,start,end) in enumerate(lines):
        along=-b*x+a*y
        # Apply the line around its visible and missing interval rather than partition
        # unrelated parts of the stone.
        side=(a*x+b*y>=r)&(along>=start-42)&(along<=end+42)
        groups|=side.astype(np.uint8)<<bit
    sy,sx=np.nonzero(donors)
    ty,tx=np.nonzero(missing)
    donor_locations=np.column_stack((sy,sx))
    donor_colors=patch[sy,sx,:3].astype(np.float32)
    donor_group=groups[sy,sx]
    dest_groups=groups[ty,tx]
    colors=np.empty((len(ty),3),np.float32)
    for group in np.unique(dest_groups):
        eligible=donor_group==group
        if eligible.sum()<24:
            eligible=np.ones(len(donor_group),bool)
        targets=dest_groups==group
        pixels=np.column_stack((ty[targets],tx[targets]))
        tree=cKDTree(donor_locations[eligible])
        distances,indices=tree.query(pixels,k=24)
        # Keep nearest colour changes sharp, interpolating only nearby compatible
        # samples to avoid drawing the donor boundary through the crystal.
        palette=donor_colors[eligible][indices]
        delta=np.linalg.norm(palette-palette[:,:1],axis=2)
        weights=np.exp(-np.maximum(0,distances-distances[:,:1])*.26)*np.exp(-delta*.036)
        colors[targets]=(palette*weights[:,:,None]).sum(axis=1)/weights.sum(axis=1,keepdims=True)
    return np.rint(colors).clip(0,255).astype(np.uint8)


def repair_logo_facets(source, result, distance, erase, fixed):
    from PIL import ImageDraw
    from scipy import ndimage
    from scipy.spatial import ConvexHull

    red,green,blue=np.moveaxis(source[:,:,:3].astype(np.int16),2,0)
    # Read the original facets, including edges falling inside the coarse initial boxes.
    contour=(source[:,:,3]>=185)&(red<67)&(green<60)&(blue<64)&(blue-red<10)&(blue-green<28)
    labels,_=ndimage.label(ndimage.maximum_filter(contour,size=35))
    repaired=0
    for index,bounds in enumerate(ndimage.find_objects(labels),1):
        y,x=np.where(contour[bounds]&(labels[bounds]==index))
        if len(x)<85 or min(np.ptp(x),np.ptp(y))<23:
            continue
        points=np.column_stack((x,y))
        if np.linalg.matrix_rank(points-points[0])<2:
            continue
        hull=ConvexHull(points)
        patch=result[bounds]
        original=source[bounds]
        mask=Image.new("L",patch.shape[1::-1])
        ImageDraw.Draw(mask).polygon([tuple(point) for point in points[hull.vertices]],fill=255)
        inside=np.asarray(mask)>0
        missing=inside&erase[bounds]&(patch[:,:,3]<195)&(original[:,:,3]>=175)&~fixed[bounds]
        donors=inside&(patch[:,:,3]>=225)&(distance[bounds]>2.5)&~fixed[bounds]
        if missing.sum()<25 or donors.sum()<max(48,missing.sum()*.28):
            continue
        patch[missing,:3]=fill_logo_planes(patch,donors,missing)
        patch[missing,3]=original[missing,3]
        repaired+=1
    return repaired


def compact_logo_symbol(source, box):
    from scipy import ndimage

    x,y,right,bottom=box
    radius=max(4,min(12,round((bottom-y)*.1)))
    x0,y0=max(0,x-2*radius),max(0,y-2*radius)
    x1,y1=min(source.shape[1],right+2*radius),min(source.shape[0],bottom+2*radius)
    patch=source[y0:y1,x0:x1]
    rgb=patch[:,:,:3]
    white=(patch[:,:,3]>=224)&(rgb.min(axis=2)>=180)&(np.ptp(rgb,axis=2)<=27)
    labels,_=ndimage.label(white,structure=np.ones((3,3),bool))
    counts=np.bincount(labels.ravel())
    inside=np.bincount(labels[y-y0:bottom-y0,x-x0:right-x0].ravel(),minlength=len(counts))
    eligible=(np.arange(len(counts))!=0)&(counts>=24)&(inside>=.42*counts)
    if not eligible.any():
        return None
    seeds=np.isin(labels,np.flatnonzero(eligible&(counts>=.23*counts[eligible].max())))
    core=(ndimage.distance_transform_edt(~seeds)<=radius)&(patch[:,:,3]>=210)
    return (slice(y0,y1),slice(x0,x1)),core


def tall_logo_mark(source, box):
    from scipy import ndimage

    x,y,right,bottom=box
    height=bottom-y
    if height<70:
        return None
    radius=max(5,min(12,round(height*.05)))
    bounds=(slice(max(0,y-2*radius),bottom+2*radius),slice(max(0,x-radius),right+radius))
    patch=source[bounds]
    red,green,blue=np.moveaxis(patch[:,:,:3].astype(np.int16),2,0)
    bright=(patch[:,:,3]>=220)&(red>=170)&(blue>=125)&(blue>=green-12)&(red>=green)
    labels,_=ndimage.label(bright,structure=np.ones((3,3),bool))
    counts=np.bincount(labels.ravel())
    counts[0]=0
    if counts.max()<height*2:
        return None
    largest=labels==counts.argmax()
    if np.count_nonzero(largest.any(axis=1))<height*.55:
        return None
    chosen=np.isin(labels,np.flatnonzero(counts>=max(40,counts.max()*.05)))
    if chosen.sum()<.4*np.count_nonzero(patch[:,:,3]>=220):
        return None
    core=(ndimage.distance_transform_edt(~chosen)<=radius)&(patch[:,:,3]>=195)
    return bounds,core


def separate_logo_outline(source, result, erase, protected, symbols):
    from scipy import ndimage

    rgb=source[:,:,:3].astype(np.int16)
    alpha=source[:,:,3]
    keep=np.zeros(alpha.shape,bool)
    for x,y,right,bottom in protected:
        box=[x,y,right,bottom]
        symbol=compact_logo_symbol(source,box) if box in symbols else tall_logo_mark(source,box)
        if symbol is not None:
            bounds,core=symbol
            keep[bounds]|=core
        else:
            padding_y=min(19,max(9,round((bottom-y)*.18)))
            padding_x=min(14,max(6,round((right-x)*.025)))
            keep[max(0,y-padding_y):bottom+padding_y,max(0,x-padding_x):right+padding_x]=True
    peak=rgb.max(axis=2)
    chroma=np.ptp(rgb,axis=2)
    samples=rgb[(alpha>=180)&(peak<125)&(chroma>29)&erase&~keep]
    if len(samples)<180:
        return None
    colors,counts=np.unique(samples//8,axis=0,return_counts=True)
    mode=counts.argmax()
    if counts[mode]<.25*len(samples):
        return None
    shade=np.median(samples[np.all(samples//8==colors[mode],axis=1)],axis=0)
    outline=(np.max(np.abs(rgb-shade),axis=2)<=32)&(alpha>=150)&(chroma>max(26,np.ptp(shade)*.5))&(peak<shade.max()+33)
    closed=ndimage.binary_fill_holes(ndimage.binary_closing(outline,iterations=2))
    labels,_=ndimage.label(closed,structure=np.ones((3,3),bool))
    glyphs=np.zeros(alpha.shape,bool)
    fixed=keep&(alpha>=218)
    for index,bounds in enumerate(ndimage.find_objects(labels),1):
        piece=labels[bounds]==index
        size=piece.sum()
        if (piece&keep[bounds]).sum()>=size*.32:
            fixed[bounds]|=piece
        elif size>=25 and (piece&erase[bounds]).sum()>=size*.2:
            glyphs[bounds]|=piece
    glyphs&=~fixed
    if (glyphs&erase).sum()<.25*np.count_nonzero((alpha>=180)&erase&~keep):
        return None
    distance=ndimage.distance_transform_edt(~glyphs)
    fade=np.where((alpha<246)&(ndimage.distance_transform_edt(~fixed)>5),np.clip((distance-29)/18,0,1),1.)
    fade[(distance<=1.7)&~fixed]=0
    result[:,:,3]=np.rint(alpha*fade).astype(np.uint8)
    repaired=repair_logo_facets(source,result,distance,erase,fixed)
    return Image.fromarray((fixed*255).astype(np.uint8)),glyphs,outline,tuple(np.rint(shade).astype(int)),repaired



def logo_fill_texture(pixels, inside):
    from scipy import ndimage

    height=inside.shape[0]
    rgb=pixels[:,:,:3].astype(np.float32)
    palette=np.zeros((height,3),np.float32)
    rows=np.flatnonzero(inside.sum(axis=1)>=3)
    for y in rows:
        palette[y]=np.median(rgb[y,inside[y]],axis=0)
    rows_axis=np.arange(height)
    palette=np.column_stack([np.interp(rows_axis,rows,palette[rows,c]) for c in range(3)])
    palette=ndimage.gaussian_filter1d(palette,max(1,height*.035),axis=0)
    nearest=ndimage.distance_transform_edt(~inside,return_distances=False,return_indices=True)
    sampled=ndimage.gaussian_filter(rgb[tuple(nearest)],(.65,.65,0))
    facets=sampled-ndimage.gaussian_filter(sampled,(4.5,4.5,0))
    return np.rint(np.clip(palette[:,None,:]+np.clip(facets,-54,54)*.68,0,255)).astype(np.uint8)


def textured_logo_stamp(translation, crop, glyphs, outline, stroke_color, font_path, color):
    from PIL import ImageDraw, ImageFilter, ImageFont
    from scipy import ndimage

    width,height=crop.size
    pixels=np.asarray(crop)
    inside=glyphs&~outline&(pixels[:,:,3]>=225)&(pixels[:,:,:3].max(axis=2)>115)
    if width<32 or height<22 or inside.sum()<75 or "\n" in translation:
        return game_logo_stamp(translation,crop.size,font_path,color)
    rows=np.flatnonzero(inside.sum(axis=1)>=3)
    xs=np.flatnonzero(inside.sum(axis=0)>=3)
    if rows.size<6 or xs.size<8:
        return game_logo_stamp(translation,crop.size,font_path,color)
    texture=logo_fill_texture(pixels,inside)

    # Match the measured source footprint, including a supported stem slant.
    edge_x=ndimage.sobel(glyphs.astype(float),axis=1)
    edge_y=ndimage.sobel(glyphs.astype(float),axis=0)
    vertical=np.abs(edge_x)>2
    slopes=edge_y[vertical]/edge_x[vertical]
    right=np.count_nonzero((slopes>=.22)&(slopes<=.72))
    left=np.count_nonzero((slopes<=-.22)&(slopes>=-.72))
    slant=.17 if right>1.14*left else -.17 if left>1.14*right else 0.
    rim=ndimage.distance_transform_edt(outline&glyphs)
    local_rim=rim[rim>0]
    stroke=max(2,min(round(height*.085),round(np.percentile(local_rim,80)*1.85))) if local_rim.size else max(2,round(height*.06))
    font=ImageFont.truetype(font_for_lettering(font_path, translation),120)
    bounds=font.getbbox(translation)
    letter=Image.new("L",(max(1,bounds[2]-bounds[0]),max(1,bounds[3]-bounds[1])))
    ImageDraw.Draw(letter).text((-bounds[0],-bounds[1]),translation,font=font,fill=255)
    ink_box=letter.getbbox()
    if not ink_box:
        return game_logo_stamp(translation,crop.size,font_path,color)
    letter=letter.crop(ink_box)
    h=round(np.clip(rows[-1]-rows[0]+1,height*.56,height*.79))
    origin_w=xs[-1]-xs[0]+1
    natural_w=letter.width*h/letter.height
    w=round(min(width-2*stroke-round(abs(slant)*h),np.clip(natural_w,origin_w*.83,origin_w*1.02)))
    if w<8:
        return game_logo_stamp(translation,crop.size,font_path,color)
    letter=letter.resize((w,h),Image.Resampling.LANCZOS)
    pad=stroke*3
    mask=Image.new("L",(width+2*pad,height+2*pad))
    anchor_x=np.clip((int(xs[0])+int(xs[-1]))/2,w*.5,width-w*.5)
    anchor_y=np.clip((int(rows[0])+int(rows[-1]))/2,h*.5,height-h*.5)
    mask.paste(letter,(pad+round(anchor_x-w/2),pad+round(anchor_y-h/2)))
    if slant:
        mask=mask.transform(mask.size,Image.Transform.AFFINE,(1,slant,-slant*(pad+anchor_y),0,1,0),Image.Resampling.BICUBIC)
    outline_mask=mask.filter(ImageFilter.MaxFilter(stroke*2+1))
    distance=ndimage.distance_transform_edt(~glyphs)
    halo=(distance>=3)&(distance<=max(7,stroke*2))&(pixels[:,:,3]>=30)&(pixels[:,:,3]<180)
    halos=pixels[:,:,:3][halo]
    halos=halos[(halos[:,2].astype(np.int16)-halos[:,1]>30)]
    halo_color=tuple(np.median(halos,axis=0).astype(int)) if len(halos)>=30 else (162,53,222)
    stamp=Image.new("RGBA",mask.size,halo_color)
    stamp.putalpha(outline_mask.filter(ImageFilter.GaussianBlur(max(3,stroke*1.35))).point(lambda value: round(value*.72)))
    stroke_layer=Image.new("RGBA",mask.size,stroke_color)
    stroke_layer.putalpha(outline_mask)
    stamp.alpha_composite(stroke_layer)
    fill=Image.fromarray(np.pad(texture,((pad,pad),(pad,pad),(0,0)),mode="edge")).convert("RGBA")
    fill.putalpha(mask)
    stamp.alpha_composite(fill)
    return stamp



def logo_title_box(box, regions):
    x,y,r,b=box
    left,top,right,bottom=box
    center=(y+b)/2
    for neighbor in regions:
        nx,ny,nr,nb=neighbor["box"]
        adjacent=(ny+nb)/2
        if adjacent==center or min(r,nr)-max(x,nx)<.65*min(r-x,nr-nx) or nb<=y or ny>=b:
            continue
        if abs(adjacent-center)<.54*min(nb-ny,b-y):
            continue
        boundary=(max(y,ny)+min(b,nb))//2
        gap=max(2,round(min(nb-ny,b-y)*.02))
        if center<adjacent:
            bottom=min(bottom,boundary-gap)
        else:
            top=max(top,boundary+gap)
    return (left,top,right,bottom) if bottom-top>=max(22,.62*(b-y)) else box


def game_panel_frame(pixels):
    # A frame gives a sustained contrast transition on all four opposing sides.
    rgb=pixels[:,:,:3].astype(np.int16)
    edges=[]
    for axis in (0,1):
        panel=rgb.transpose(1,0,2) if axis==0 else rgb
        span,length=panel.shape[:2]
        sample=panel[round(span*.2):round(span*.8)]
        band=round(length*.08)
        if band<5:
            return None
        jumps=np.abs(sample[:,2:]-sample[:,:-2]).max(axis=2)
        rails=np.flatnonzero((jumps>27).mean(axis=0)>=.88)+1
        near=rails[(rails>=3)&(rails<=band)]
        far=rails[(rails>=length-band)&(rails<=length-4)]
        if not (near.size and far.size):
            return None
        inner,outer=int(near[-1])+1,int(far[0])
        if abs(inner-(length-outer))>max(6,length*.025):
            return None
        edges.append((inner,outer))
    (top,bottom),(left,right)=edges
    return left,top,right,bottom


def clip_game_text_box(box, bounds):
    x,y,r,b=box
    left,top,right,bottom=bounds
    return max(x,left),max(y,top),min(r,right),min(b,bottom)


def restore_game_frame(result, reference, box, frame):
    x,y,r,b=box
    left,top,right,bottom=frame
    if x<left:
        result[y:b,:left]=reference[y:b,:left]
    if r>right:
        result[y:b,right:]=reference[y:b,right:]
    if y<top:
        result[:top,x:r]=reference[:top,x:r]
    if b>bottom:
        result[bottom:,x:r]=reference[bottom:,x:r]


def expand_game_layout_box(pixels, box, original_box, occupied, bounds):
    x, y, right, bottom = box
    neighbors = [other for other in occupied if tuple(other) != original_box]

    def empty(strip, reference, axis):
        left, top, end, low = strip
        if left < bounds[0] or top < bounds[1] or end > bounds[2] or low > bounds[3]:
            return False
        if any(left < other[2] and end > other[0] and top < other[3] and low > other[1] for other in neighbors):
            return False
        background = np.median(reference, axis=axis, keepdims=True)
        delta = np.abs(pixels[top:low, left:end].astype(np.int16) - background)
        return bool(delta.size and np.max(delta[:, :, 3]) <= 12 and np.max(delta[:, :, :3]) <= 22)

    width, height = right - x, bottom - y
    for _ in range(min(64, width)):
        if not empty((right, y, right + 1, bottom), pixels[y:bottom, max(x, right-3):right], 1):
            break
        right += 1
    for _ in range(min(12, width // 4)):
        if not empty((x - 1, y, x, bottom), pixels[y:bottom, x:min(right, x+3)], 1):
            break
        x -= 1
    for _ in range(min(12, max(3, height // 3))):
        if not empty((x, y - 1, right, y), pixels[y:min(bottom, y+3), x:right], 0):
            break
        y -= 1
    for _ in range(min(8, max(3, height // 3))):
        if not empty((x, bottom, right, bottom + 1), pixels[max(y, bottom-3):bottom, x:right], 0):
            break
        bottom += 1
    return x, y, right, bottom


def render_game_layout(original, regions, extra, font_path):
    start=time.monotonic()
    kind=game_image_kind(original, extra.get("assetName",""))
    labels={"logo":"透明 Logo","lettering":"透明花字","background":"带底图图片"}
    emit("status",f"识别素材类型 · {labels[kind]} · {len(regions)} 个文字区域")
    source=np.asarray(original)
    background=matching_game_background(source,extra.get("cleanImage"),regions) if kind=="background" else None
    frame=game_panel_frame(background if background is not None else source) if kind=="background" else None
    gap=max(4,min(10,round(min(original.size)*.01)))
    if frame:
        left,top,right,bottom=frame
        safe=(left+gap,top+gap,right-gap,bottom-gap)
    result=np.array(original)
    erase_logo = np.zeros(source.shape[:2], dtype=bool) if kind == "logo" else None
    separated=None
    if erase_logo is not None:
        for region in regions:
            x,y,right,bottom=region["box"]
            margin=max(4,min(15,round((bottom-y)*.12)))
            erase_logo[max(0,y-margin):bottom+margin,max(0,x-margin):right+margin]=True
        separated=separate_logo_outline(source,result,erase_logo,extra.get("protectBoxes",[]),extra.get("protectSymbols",[]))
    overlays=[]
    occupied=list(extra.get("occupiedBoxes",[region["box"] for region in regions]))
    failures=[]
    from_base=0
    patched=0
    for index,region in enumerate(regions,1):
        box=tuple(region["box"]); x,y,r,b=box
        crop=original.crop(box)
        try:
            if kind=="lettering":
                overlay,_=program_layer(crop,region["translation"],font_path,ink_components(crop),region.get("writingMode","auto"))
                result[y:b,x:r]=0
            elif kind=="logo":
                colors=np.asarray(crop)
                color=game_ink(colors[colors[:,:,3]>150],True)
                logo_font=str(Path(font_path).with_name("msyhbd.ttc"))
                if separated is None:
                    overlay=game_logo_stamp(region["translation"],crop.size,logo_font,color)
                else:
                    _,glyphs,outline,stroke,_=separated
                    x,y,r,b=logo_title_box(box,regions)
                    crop=original.crop((x,y,r,b))
                    overlay=textured_logo_stamp(region["translation"],crop,glyphs[y:b,x:r],outline[y:b,x:r],stroke,logo_font,color)
                    x-=(overlay.width-crop.width)//2
                    y-=(overlay.height-crop.height)//2
            else:
                text=region.get("text","").strip()
                heading = len(text) > 10 and b-y >= 24 and r-x >= 180 and text.isascii() and text.upper()==text and any(c.isalpha() for c in text)
                first_body=None
                if heading:
                    below=(row[1] for row in occupied if y+gap<row[1]<=b+gap
                           and min(r,row[2])-max(x,row[0])>=.25*min(r-x,row[2]-row[0]))
                    first_body=min(below,default=None)
                    if first_body is not None:
                        b=min(b,first_body)
                if frame:
                    if background is not None:
                        restore_game_frame(result,background,(x,y,r,b),frame)
                    x,y,r,b=clip_game_text_box((x,y,r,b),frame)
                if r<=x or b<=y:
                    raise ValueError("文字区域位于边框外，请调整选区")
                label = repair_bright_panel_label(source,background,result,box) if background is not None and 1 <= len(text) <= 8 and b-y <= 60 else None
                if label is None:
                    patch=result[y:b,x:r]
                    mask,used_base=repair_game_region(patch,background[y:b,x:r] if background is not None else None,heading)
                    original_patch=source[y:b,x:r]
                    ink=mask & (np.max(np.abs(original_patch[:,:,:3].astype(np.int16)-patch[:,:,:3]),axis=2)>32)
                    color=game_ink(original_patch[ink],False)
                    source_size=game_reference_font_size(mask,b-y,text)
                else:
                    (x,y,r,b),color=label
                    used_base=False
                    source_size=max(8,b-y-4)
                from_base+=int(used_base)
                patched+=int(not used_base)
                if frame:
                    x,y,r,b=clip_game_text_box((x,y,r,b),safe)
                if first_body is not None:
                    b=min(b,first_body-gap)
                if r<=x or b<=y:
                    raise ValueError("文字区域内没有足够的排版空间，请调整选区")
                lettering_font=str(Path(font_path).with_name("msyhbd.ttc")) if heading else font_path
                translation = region["translation"]
                centered = heading or label is not None
                try:
                    overlay = game_layout_stamp(translation, (r-x, b-y), lettering_font, color,
                                                heading=heading, centered=centered, source_size=source_size)
                except GameLayoutFitError:
                    try:
                        overlay = game_layout_stamp(translation, (r-x, b-y), lettering_font, color,
                                                    heading=heading, centered=centered, source_size=source_size, compact=True)
                    except GameLayoutFitError:
                        bounds = safe if frame else (0, 0, original.width, original.height)
                        if first_body is not None:
                            bounds = bounds[:3] + (min(bounds[3], first_body-gap),)
                        expanded = expand_game_layout_box(result, (x,y,r,b), box, occupied, bounds)
                        if expanded == (x,y,r,b):
                            raise
                        x,y,r,b = expanded
                        overlay = game_layout_stamp(translation, (r-x, b-y), lettering_font, color,
                                                    heading=heading, centered=centered, source_size=source_size, compact=True)
                        occupied.append(expanded)
            overlays.append((x,y,overlay))
        except ValueError as exc:
            failures.append(f"区域 {index}：{exc}")
    if failures:
        raise ValueError("\n".join(failures))
    protected=separated[0] if separated is not None else feather_game_logo(source,result,erase_logo,extra.get("protectBoxes",[])) if erase_logo is not None else None
    final=Image.fromarray(result)
    for x,y,overlay in overlays:
        final.alpha_composite(overlay,(x,y))
    if protected is not None:
        final.paste(original,(0,0),protected)
    if separated is not None:
        emit("status",f"Logo 保留原装饰轮廓 · 补绘重叠区域 {separated[4]} 处")
    emit("status",f"{labels[kind]} · 底图恢复 {from_base} 区 · 局部修补 {patched} 区 · 排版 {time.monotonic()-start:.2f} 秒")
    return final


def mosaic_target_model(directory):
    path = Path(directory) / "ComfyUI/models/mosaic-region-targets/active.pt"
    try:
        info = path.stat()
    except FileNotFoundError:
        return path, None
    return path, f"{info.st_mtime_ns}:{info.st_size}"


def predict_mosaic_target(image, model_file, box, classifier_code):
    import torch
    torch.set_num_threads(min(4, torch.get_num_threads()))
    state = torch.load(model_file, map_location="cpu", weights_only=True)
    classifier = {"__name__": "llmchat_region_classifier"}
    exec(classifier_code, classifier)
    return classifier["predict"](image, box, state)


async def run(data):
    if data["mode"] == "mosaic-target-status":
        _, revision = mosaic_target_model(data["directory"])
        emit("result", {"revision": revision})
        return
    if data["mode"] == "open":
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=8)) as session:
            await ready(session, Path(data["directory"]))
        emit("result", {"url": BASE})
        return
    steps = int(data["steps"])
    if data["mode"] != "program" and not 1 <= steps <= 100:
        raise ValueError("采样步数须为 1–100")
    with Image.open(io.BytesIO(base64.b64decode(data["image"], validate=True))) as source:
        original = source.convert("RGBA")
    if data["mode"] == "mosaic-target-predict":
        path, revision = mosaic_target_model(data["directory"])
        result = {}
        if revision and revision == data["profile"].get("revision"):
            with path.open("rb") as model_file:
                info = os.fstat(model_file.fileno())
                if revision == f"{info.st_mtime_ns}:{info.st_size}":
                    result = predict_mosaic_target(original, model_file, data["profile"]["box"], data["regionClassifier"])
        emit("result", result)
        return
    if data["mode"] == "workflow-input":
        filename = workflow_input_name(data["profile"].get("name", ""))
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=120)) as session:
            await ready(session, Path(data["directory"]))
            name = await upload_image(session, original, "input", filename)
        emit("result", {"name": name})
        return
    if data["mode"] == "mosaic-workflow":
        emit("result", await prepare_mosaic_workflow(original, data, steps))
        return
    workflow_times = []
    if data["mode"] == "mosaic":
        result = await repair_mosaic(original, data, steps, workflow_times)
        emit("result", {"image": base64.b64encode(png(result)).decode("ascii"),
                        **({"workflowMs": sum(workflow_times)} if workflow_times else {})})
        return
    if data["mode"] == "ocr-prepare":
        extra=data["profile"]
        answer=annotated_ocr_sheet(original,extra["cleanImage"]) if extra.get("cleanImage") else transparent_ocr_sheet(original,extra.get("assetName",""))
        emit("result",answer)
        return
    regions = data["regions"]
    if not regions:
        raise ValueError("请勾选需要重绘的文字区域")
    for region in regions:
        x, y, right, bottom = region["box"]
        if not (0 <= x < right <= original.width and 0 <= y < bottom <= original.height and region["translation"].strip()):
            raise ValueError("请检查文字区域坐标和译文")
    composed = original.copy()
    lettering_canvas = Image.new("RGBA", original.size)
    drafts = []
    fonts = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
    font_names = ("msyh.ttc", "simhei.ttf", "simkai.ttf") if data["mode"] == "layout" else ("simkai.ttf", "msyh.ttc", "simhei.ttf")
    font = next((str(fonts / name) for name in font_names if (fonts / name).is_file()), None)
    if not font:
        raise ValueError("缺少中文字体，请安装楷体、微软雅黑或黑体")
    if data["mode"] == "layout":
        result=render_game_layout(original,regions,data["profile"],font)
        emit("result",{"image":base64.b64encode(png(result)).decode("ascii")})
        return
    if data["mode"] == "auto-layout":
        bold_font = fonts / "msyhbd.ttc"
        emit("result", automatic_layout(original, regions, data["profile"], str(bold_font) if bold_font.is_file() else font))
        return
    profile = data["profile"]
    cancel_path = data.get("cancelPath")
    await check_mosaic_cancel(None, cancel_path)
    automatic = data["mode"] == "model" and profile.get("kind") == "auto"
    local_pixels = local_mask = None
    if automatic and profile.get("localImage"):
        with Image.open(io.BytesIO(base64.b64decode(profile["localImage"], validate=True))) as local_image:
            if local_image.size != original.size:
                raise ValueError("本地排字结果尺寸与原图不一致")
            local_pixels = np.asarray(local_image.convert("RGBA"))
        local_mask = np.any(local_pixels != np.asarray(original), axis=2)

    protect_boxes = profile.get("protectBoxes", []) if automatic else []

    def overlaps_prepared(box):
        left, top, right, bottom = box
        return (any(max(left, x) < min(right, end) and max(top, y) < min(bottom, low)
                    for x, y, end, low in protect_boxes)
                or local_mask is not None and np.any(local_mask[top:bottom, left:right]))

    if automatic:
        workflows = {}
        models = {"ui": "turbo", "texture": "2511", "lettering": "2511", "turbo": "turbo", "2511": "2511"}
        alpha = np.asarray(original.getchannel("A"))
        for index, region in enumerate(regions, 1):
            if transparent_box_cuts_ink(alpha, region["box"]):
                raise ValueError(f"区域 {index}：选框截断了透明图中的笔画或装饰，请将说明文字与按钮或底图分开框选")
            name = region.get("workflow")
            options = profile["workflows"].get(name)
            if not options or options.get("kind") != models.get(name) or not 1 <= options.get("steps", 0) <= 100:
                raise ValueError("重绘区域的工作流配置无效")
            workflows[name] = {**options, "seed": profile["seed"]}
    relocated = []
    occupied = [tuple(region["box"]) for region in regions]
    for index, region in enumerate(regions, 1):
        await check_mosaic_cancel(None, cancel_path)
        box = occupied[index-1]
        if overlaps_prepared(box):
            raise ValueError(f"区域 {index}：重绘选框与已排字或保留原字范围重叠，请复核选区")
        crop = original.crop(box)
        transparent = crop.getchannel("A").getextrema()[0] < 255
        protected = ink_components(crop) if transparent else np.zeros((crop.height,crop.width),dtype=bool)
        writing_mode = region.get("writingMode", "auto")
        target_drafts = drafts
        try:
            draft, lettering = program_layer(crop, region["translation"], font, protected, writing_mode)
        except InsufficientInk as exc:
            peers = occupied[:index-1] + occupied[index:] + protect_boxes
            corrected = None if transparent else nearby_opaque_ink(original, box, peers)
            if corrected and overlaps_prepared(corrected):
                corrected = None
            if corrected:
                crop = original.crop(corrected)
                protected = np.zeros((crop.height,crop.width),dtype=bool)
                try:
                    draft, lettering = program_layer(crop, region["translation"], font, protected, writing_mode)
                except InsufficientInk:
                    corrected = None
            if corrected is None:
                if automatic or profile.get("requireAllRegions"):
                    raise InsufficientInk(f"区域 {index} / {len(regions)} · {exc}")
                emit("status", f"区域 {index} / {len(regions)} · {exc}，已保留原图")
                continue
            emit("status", f"区域 {index} / {len(regions)} · 已校正选区 {box} → {corrected}")
            box = occupied[index-1] = corrected
            target_drafts = relocated
        target_drafts.append((index, box, region["translation"].strip(), crop, draft, lettering, protected, transparent))
    drafts.extend(relocated)
    if not drafts:
        raise InsufficientInk("所选区域都没有足够的可见笔画，请调整范围")
    for _, box, _, _, draft, lettering, _, _ in drafts:
        lettering_canvas.paste(lettering, box)
        composed.paste(draft, box)
    if data["mode"] == "program":
        emit("result", {"image": base64.b64encode(png(composed)).decode("ascii"), "layer": base64.b64encode(png(lettering_canvas)).decode("ascii")})
        return
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=120)) as session:
        gpu_config = data.get("gpuScheduling")
        gpu_endpoint = None
        backend_ready = False
        easy_cache = None
        # Group requests by model, then paste in the original region order.
        work = sorted(drafts, key=lambda draft: workflows[regions[draft[0]-1]["workflow"]]["kind"] != "turbo") if automatic else drafts
        layers = {}
        for i, box, translation, crop, draft, lettering, protected, transparent in work:
            await check_mosaic_cancel(session, cancel_path)
            label = f"区域 {i} / {len(regions)}"
            chosen = workflows[regions[i-1]["workflow"]] if automatic else profile
            region_steps = chosen["steps"] if automatic else steps
            if automatic:
                label += " · " + chosen.get("label", chosen["kind"])
            try:
                model_input = lettering if transparent else draft
                try_step_reuse = (automatic and not chosen.get("benchmark")
                                  and text_redraw_reference_area(crop, chosen, translation, transparent) == .25)
                cache = text_redraw_cache_paths(data["directory"], chosen, region_steps, translation,
                                                crop, model_input, protected, transparent, try_step_reuse) if automatic else ()
                cached = cache[0] if cache else None
                layer = None
                for path in cache:
                    raw = read_mosaic_patch_cache(path)
                    if not raw:
                        continue
                    with Image.open(io.BytesIO(raw)) as saved:
                        if saved.size == crop.size:
                            layer = saved.convert("RGBA")
                            emit("status", f"{label} · 已复用区域结果")
                            break
                if layer is None:
                    if cached is not None:
                        chosen = {**chosen, "seed": int(cached.stem[:12], 16)}
                    if not backend_ready:
                        await ready(session, Path(data["directory"]), cancel_path, False, gpu_config)
                        gpu_endpoint = gpu_config["endpoint"] if gpu_config and gpu_config.get("confirmed") else None
                        backend_ready = True
                    if try_step_reuse:
                        if easy_cache is None:
                            easy_cache = await supports_easy_cache(session)
                        if easy_cache:
                            chosen = {**chosen, "reuseSamplerSteps": True}
                            cached = cache[1] if cache else None
                            emit("status", f"{label} · 已启用采样步复用")
                    layer = await render(session, crop, model_input, translation, region_steps, label, chosen,
                                         workflow_times, gpu_endpoint, cancel_path)
                    if transparent:
                        layer = refine_transparent_lettering(draft, layer, protected)
                    elif automatic and chosen.get("category") in {"ui", "texture", "lettering"}:
                        layer = preserve_smooth_lettering_background(crop, layer)
                    layer.paste(crop, (0,0), Image.fromarray(protected))
                    if cached is not None:
                        write_mosaic_patch_cache(cached, png(layer))
                        trim_mosaic_patch_cache(cached.parent)
            except Exception as exc:
                raise RuntimeError(f"{label}：{exc}") from exc
            if automatic:
                layers[i] = layer
            else:
                composed.paste(layer, box)
        if automatic:
            for i, box, *_ in drafts:
                composed.paste(layers[i], box)
    if local_mask is not None:
        pixels = np.array(composed)
        pixels[local_mask] = local_pixels[local_mask]
        composed = Image.fromarray(pixels)
    emit("result", {"image": base64.b64encode(png(composed)).decode("ascii"), "renderedBoxes": [list(box) for box in occupied],
                    **({"workflowMs": sum(workflow_times)} if workflow_times else {})})


def watch_ocr_cancellation(cancel_path):
    marker = Path(cancel_path)
    if marker.exists():
        raise RuntimeError("OCR 预处理已取消")

    def watch():
        while not marker.exists():
            time.sleep(0.1)
        emit("error", "OCR 预处理已取消")
        os._exit(1)

    threading.Thread(target=watch, daemon=True).start()


if __name__ == "__main__":
    try:
        data = json.load(sys.stdin)
        if data.get("mode") == "ocr-prepare" and data.get("cancelPath"):
            watch_ocr_cancellation(data["cancelPath"])
        asyncio.run(run(data))
    except Exception as exc:
        emit("error", str(exc) or type(exc).__name__)
        sys.exit(1)
