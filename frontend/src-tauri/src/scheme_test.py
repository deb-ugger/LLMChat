"""Adapters for locally installed restoration projects. JSON-line worker protocol."""
import base64
import contextlib
import io
import json
import os
from pathlib import Path
import sys
import subprocess
import threading
import time
import hashlib
import shutil
import uuid
import re
import shlex
import tempfile
import codecs
import importlib.util
import urllib.request

import numpy as np
from PIL import Image, ImageDraw, ImageOps


_EMIT_LOCK = threading.Lock()

def emit(kind, value, output=None):
    with _EMIT_LOCK:
        print(json.dumps({"type": kind, "value": value}, ensure_ascii=True), file=output, flush=True)


def selected_mask(image, regions):
    mask = np.zeros((image.height, image.width), bool)
    for region in regions:
        box = region["box"]
        if len(box) != 4 or any(type(v) is not int for v in box):
            raise ValueError("蒙版坐标必须是整数")
        x, y, r, b = box
        if not (0 <= x < r <= image.width and 0 <= y < b <= image.height):
            raise ValueError("蒙版超出图片范围")
        mask[y:b, x:r] = True
    mask &= np.asarray(image.getchannel("A")) > 0
    if not mask.any():
        raise ValueError("请为图片添加可编辑蒙版")
    return mask


def paste_selected(original, generated, mask):
    if generated.size != original.size:
        raise ValueError("方案输出尺寸与原图不一致")
    pixels = np.array(original)
    pixels[mask, :3] = np.asarray(generated.convert("RGB"))[mask]
    return Image.fromarray(pixels)


def requirements(engine):
    return {"aletheia": ["decensor.py", "models/deepcreampy/mosaic.onnx"],
            "deepcreampy": ["predict.py", "models/deepcreampy/mosaic.onnx"],
            "hentai": ["detector.py", "models/mrcnn/weights.onnx"],
            "codeformer": ["basicsr/archs/codeformer_arch.py", "weights/CodeFormer/codeformer_inpainting.pth"],
            "lada": ["lada/restorationpipeline/basicvsrpp_mosaic_restorer.py"], "jasna": []}[engine]


def crops(image, regions, mask, target):
    for region in regions:
        x, y, r, b = region["box"]
        side = max(target, round(max(r-x, b-y) * 1.5))
        width, height = min(side, image.width), min(side, image.height)
        left = max(0, min((x+r-width)//2, image.width-width))
        top = max(0, min((y+b-height)//2, image.height-height))
        bounds = (left, top, left+width, top+height)
        crop = image.crop(bounds).convert("RGB").resize((target, target), Image.Resampling.LANCZOS)
        local = mask[top:top+height, left:left+width]
        scaled = np.asarray(Image.fromarray(local).resize((target, target), Image.Resampling.NEAREST))
        yield crop, scaled, bounds


JASNA_SCHEMA = []
JASNA_DETECTION_SOURCES = {}
IMAGE_SUFFIXES = (".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff")
VIDEO_SUFFIXES = (".mp4", ".mkv", ".avi", ".mov", ".wmv", ".flv", ".webm")


_RESOURCE_MONITOR = None
_RESOURCE_REPORT = None
_RESOURCE_FINISH_LOCK = threading.Lock()
_RESOURCE_BATCH = False


def resource_phase(phase):
    monitor=_RESOURCE_MONITOR
    if monitor is not None:monitor.set_phase(phase)


def resource_timing(stage, started, ended):
    monitor = _RESOURCE_MONITOR
    if monitor is not None:
        monitor.record_timing(stage, started, ended)


def finish_jasna_resources(status="done"):
    global _RESOURCE_MONITOR, _RESOURCE_REPORT
    with _RESOURCE_FINISH_LOCK:
        if _RESOURCE_REPORT is not None:return _RESOURCE_REPORT
        if _RESOURCE_MONITOR is None:return None
        try:_RESOURCE_REPORT=_RESOURCE_MONITOR.stop(status)
        except Exception as error:_RESOURCE_REPORT={"version":1,"status":"unavailable","samples":0,"metrics":{},"gpus":[],"issues":{"recording":str(error)}}
        finally:_RESOURCE_MONITOR=None
        if _RESOURCE_BATCH:emit("status","JASNA_RESOURCES "+json.dumps(_RESOURCE_REPORT,ensure_ascii=True),sys.__stdout__)
        return _RESOURCE_REPORT


def run_jasna_command(command, directory, secrets=(), environment=None, on_line=None, on_tick=None):
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    tail = bytearray()
    resource_phase("initializing")
    started = time.monotonic()
    first_processing = None
    next_heartbeat = started + 5
    with subprocess.Popen(command, cwd=directory, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT, creationflags=flags, env=environment) as process:
        callback_errors = []
        def drain():
            decoder = codecs.getincrementaldecoder("utf-8")("replace")
            buffered = ""
            def deliver(line):
                nonlocal first_processing
                processing = re.match(r"\[\d+/\d+\] Processing ", line) or re.search(r"Sampling:.*\d+%", line)
                if processing and first_processing is None:
                    first_processing = time.monotonic()
                if processing or "Restorer loaded" in line:
                    resource_phase("processing")
                for secret in secrets: line = line.replace(secret, "[许可证码]")
                if line.strip() and not secrets: emit("status", line[-1200:], sys.__stdout__)
                if on_line and not callback_errors:
                    try: on_line(line)
                    except Exception as error: callback_errors.append(error)
            while True:
                chunk = os.read(process.stdout.fileno(), 4096)
                if not chunk: break
                tail.extend(chunk)
                del tail[:-65536]
                buffered += decoder.decode(chunk)
                lines = buffered.replace("\r", "\n").split("\n")
                buffered = lines.pop()[-65536:]
                for line in lines: deliver(line)
            buffered += decoder.decode(b"", final=True)
            if buffered: deliver(buffered)
        reader = threading.Thread(target=drain)
        reader.start()
        while True:
            try:
                code = process.wait(timeout=.25 if on_tick else 5)
                ended = time.monotonic()
                break
            except subprocess.TimeoutExpired:
                if on_tick: on_tick()
                if time.monotonic() >= next_heartbeat:
                    emit("status", f"官方 Jasna 处理中 · {round(time.monotonic()-started)} 秒", sys.__stdout__)
                    next_heartbeat = time.monotonic() + 5
        reader.join()
        resource_timing("officialProcess", started, ended)
        if first_processing is not None and first_processing <= ended:
            resource_timing("officialStartup", started, first_processing)
            resource_timing("officialProcessing", first_processing, ended)
        if on_tick: on_tick()
        if callback_errors: raise callback_errors[0]
    logs = tail.decode("utf-8", errors="replace")
    for secret in secrets: logs = logs.replace(secret, "[许可证码]")
    resource_phase("postprocessing")
    return code, logs


def jasna_values(profile):
    if not JASNA_SCHEMA: raise ValueError("Jasna 接口清单未加载")
    values = {"--image-restoration-model-name": "sd-15-jav", "--sd15-steps": profile.get("steps", 25), "--sd15-strength": profile.get("strength", .6),
              "--sd15-seed": profile.get("seed", 0), "--restoration-model-name": profile.get("model", "basicvsrpp"),
              "--secondary-restoration": profile.get("secondary", "none")}
    if "seed" in profile and "cli" not in profile: values["--ltx-seed"] = profile["seed"]
    advanced = profile.get("cli", {})
    known = {field["flag"] for field in JASNA_SCHEMA}
    if not isinstance(advanced, dict) or any(key not in known for key in advanced):
        raise ValueError("不支持的 Jasna 参数，请更新接口清单")
    values.update({key: value for key, value in advanced.items() if value != "" and value is not None})
    return values


def jasna_arguments(profile, *, image=False, folder=False, operation="process"):
    values = jasna_values(profile)
    defaults = {field["flag"]: field.get("default") for field in JASNA_SCHEMA}
    def val(key): return values.get(key, defaults.get(key))
    model = str(val("--restoration-model-name"))
    ltx = model.startswith("ltx")
    split = ltx and val("--ltx-auto-split") not in (None, "")
    video = (not image and operation != "benchmark") or folder
    if video:
        if operation == "stream" and ltx: raise ValueError("LTX 不支持流媒体，请选择 BasicVSR++")
        if ltx and not split and val("--secondary-restoration") not in ("none", "rtx-super-res"):
            raise ValueError("LTX 局部增强仅支持关闭或 RTX Super Resolution")
        segments = bool(val("--segments"))
        if segments and folder: raise ValueError("时间范围仅支持单个视频")
        conflicts = []
        if segments:
            conflicts += [key for key in ("--fmp4", "--retarget-high-fps") if val(key)]
            if split: conflicts.append("--ltx-auto-split")
            conflicts += [key for key in ("--frame-generation", "--upscale") if val(key) not in (None,"none")]
            if operation == "stream": conflicts.append("流媒体")
        if split:
            conflicts += [key for key in ("--fmp4",) if val(key)]
            conflicts += [key for key in ("--frame-generation", "--upscale") if val(key) not in (None,"none")]
        if operation == "stream":
            conflicts += [key for key in ("--fmp4", "--retarget-high-fps") if val(key)]
            conflicts += [key for key in ("--frame-generation", "--upscale") if val(key) not in (None,"none")]
        if conflicts: raise ValueError("当前处理方式不能同时使用：" + "、".join(dict.fromkeys(conflicts)))
        clip = int(val("--max-clip-size"))
        overlap = int(val("--temporal-overlap"))
        if overlap and overlap * 2 >= clip: raise ValueError("时间重叠帧数的两倍必须小于最大处理帧数")
        for key in ("--max-detection-gap", "--min-detection-duration"):
            if int(val(key)) >= clip: raise ValueError("检测跟踪帧数必须小于最大处理帧数")
    command = []
    for field in JASNA_SCHEMA:
        key, scope = field["flag"], field["scope"]
        if key not in values or key in ("--post-export-action", "--post-export-command", "--post-export-video-command"): continue
        if scope == "image" and not (image or folder): continue
        if scope == "video" and not video: continue
        if scope == "folder" and not folder: continue
        if scope == "stream" and operation != "stream": continue
        if scope == "benchmark" and operation != "benchmark": continue
        if key == "--scene-detection" and ltx: continue
        if key.startswith("--ltx-") and not ltx: continue
        if key in ("--compile-basicvsrpp", "--denoise") and ltx and not split: continue
        if key.startswith("--rtx-") and val("--secondary-restoration") != "rtx-super-res": continue
        if key.startswith("--tvai-") and val("--secondary-restoration") != "tvai": continue
        if key.startswith("--upscale-rtx-") and val("--upscale") != "rtx-super-res": continue
        if key.startswith("--upscale-dlss5-") and val("--upscale") != "dlss5": continue
        if key.startswith("--upscale-") and val("--upscale") == "none": continue
        value = values[key]
        if field["type"] == "boolean":
            if type(value) is not bool: raise ValueError(field["label"] + "必须是开关")
            if value: command.append(key)
            elif field.get("negatable"): command.append("--no-" + key[2:])
            continue
        if field["type"] in ("integer", "number"):
            try:
                number = float(value)
                if not np.isfinite(number) or (field["type"] == "integer" and not number.is_integer()): raise ValueError()
                if "min" in field and number < field["min"]: raise ValueError()
                if "max" in field and number > field["max"]: raise ValueError()
            except (ValueError, TypeError, OverflowError): raise ValueError(field["label"] + "数值超出范围") from None
            value = int(number) if field["type"] == "integer" else number
        if "choices" in field and str(value) not in [str(choice) for choice in field["choices"]]:
            raise ValueError(field["label"] + "选项无效")
        if field["type"] == "lines":
            for line in str(value).splitlines():
                if line.strip(): command.extend([key, line.strip()])
        else: command.extend([key, str(value)])
    return command


def jasna_state_directory(profile):
    path = Path(profile.get("stateDirectory") or str(Path(profile.get("outputDirectory", "")) / ".jasna-state"))
    if not path.is_absolute(): raise ValueError("Jasna 内部状态目录必须为绝对路径")
    return path


def jasna_variant_paths(output, variants):
    return [output.with_stem(output.stem + f"_v{i}") for i in range(1, variants + 1)] if variants > 1 else [output]


def jasna_resolve_conflict(output, source, variants, policy):
    if policy not in ("auto_rename", "overwrite", "skip"): raise ValueError("无效的文件冲突策略")
    expected = jasna_variant_paths(output, variants)
    if output.resolve() == source.resolve() or any(path.resolve() == source.resolve() for path in expected):
        if policy != "auto_rename": raise ValueError("输出不能覆盖输入文件，请修改命名模板")
    elif not any(path.exists() for path in expected) or policy == "overwrite": return output, False
    elif policy == "skip": return output, True
    index = 1
    while True:
        candidate = output.with_stem(output.stem + f"_{index}")
        paths = jasna_variant_paths(candidate, variants)
        if not any(path.exists() or path.resolve() == source.resolve() for path in paths): return candidate, False
        index += 1


def jasna_output_path(profile, source, image):
    directory = source.parent if profile.get("sameAsInput") else Path(profile.get("outputDirectory", ""))
    if not directory.is_absolute(): raise ValueError("请选择绝对路径的输出目录")
    pattern = str(profile.get("cli", {}).get("--output-pattern") or "{original}_restored")
    name = pattern.replace("{original}", source.stem)
    if not name or Path(name).name != name or any(char in name for char in '<>:"/\\|?*') or name in (".", ".."):
        raise ValueError("命名模板只能包含文件名，不能包含目录、通配符或保留字符")
    extension = ".png" if image else ".mp4" if profile.get("cli", {}).get("--fmp4") else ".mkv"
    # The official GUI pattern may include a video extension. Image output remains PNG.
    if Path(name).suffix.lower() in IMAGE_SUFFIXES + VIDEO_SUFFIXES:
        name = str(Path(name).with_suffix(extension if image else Path(name).suffix))
    else: name += extension
    return directory / name


def jasna_plan(profile):
    source = Path(profile.get("input", ""))
    executable = Path(profile.get("executable", ""))
    if not source.is_absolute() or not source.is_file(): raise ValueError("请选择存在的图片或视频文件")
    if not executable.is_absolute() or not executable.is_file(): raise ValueError("请选择官方 Jasna 程序")
    image = source.suffix.lower() in IMAGE_SUFFIXES
    if not image and source.suffix.lower() not in VIDEO_SUFFIXES: raise ValueError("不支持的图片或视频格式")
    args = jasna_arguments(profile, image=image)
    token = str(profile.get("jobId") or profile.get("outputToken") or profile.get("promptId", ""))
    if not token: raise ValueError("缺少任务编号")
    key = hashlib.sha256(token.encode()).hexdigest()[:24]
    root = jasna_state_directory(profile) / "jobs" / key
    manifest = root / "job.json"
    previous = json.loads(manifest.read_text(encoding="utf-8")) if manifest.is_file() else None
    ignored = {"--codec", "--cq", "--encoder-settings", "--lut", "--sharpen", "--post-export-action", "--post-export-command", "--post-export-video-command"}
    ignored.update(("--log-level", "--no-progress", "--output-pattern"))
    processing = []
    index = 0
    while index < len(args):
        flag = args[index]
        takes_value = index + 1 < len(args) and not args[index+1].startswith("--")
        if flag not in ignored:
            processing.append(flag)
            if takes_value: processing.append(args[index+1])
        index += 2 if takes_value else 1
    source_stat, exe_stat = source.stat(), executable.stat()
    signature = hashlib.sha256(json.dumps({"input":str(source.resolve()),"size":source_stat.st_size,"mtime":source_stat.st_mtime_ns,
        "program":str(executable.resolve()),"programSize":exe_stat.st_size,"programMtime":exe_stat.st_mtime_ns,
        "parameters":processing,**({"preprocess":jasna_preprocess_identity(profile)} if image and jasna_preprocess_identity(profile) else {}),"decoder":profile.get("decoder","auto"),"destination":str(jasna_output_path(profile,source,image))},sort_keys=True,ensure_ascii=True).encode()).hexdigest()
    resumable = not image and (str(profile.get("model","")).startswith("ltx") or bool(profile.get("cli",{}).get("--segments")))
    unfinished = previous and previous.get("state") != "done" and previous.get("resumable",False)
    stale = bool(unfinished and previous["signature"] != signature)
    policy = profile.get("staleDecision") or profile.get("outdatedProgress", "ask")
    if policy not in ("ask", "start_over", "skip"): raise ValueError("无效的过时进度策略")
    if stale and policy == "ask": return {"path":previous["path"],"stale":True,"reason":"输入文件、修复参数或官方程序已变化；旧进度与当前任务不一致。"}
    if stale and policy == "skip": return {"path":previous["path"],"stale":True,"skipped":True}
    resumable = not image and (str(profile.get("model","")).startswith("ltx") or bool(profile.get("cli",{}).get("--segments")))
    resume = bool(unfinished and not stale and resumable)
    values = jasna_values(profile)
    variants = int(values.get("--sd15-variants",1)) if image else 1
    output = Path(previous["path"]) if resume else jasna_output_path(profile, source, image)
    if profile.get("cli",{}).get("--fmp4") and not image and output.suffix.lower() not in (".mp4",".mov"):
        raise ValueError("fMP4 输出模板必须使用 .mp4 或 .mov 扩展名")
    skipped = False
    if not resume: output, skipped = jasna_resolve_conflict(output, source, variants, profile.get("fileConflict","auto_rename"))
    batch = previous.get("batch") if not image and previous and previous.get("state") != "done" and previous["signature"] == signature else None
    generation = previous["generation"] if resume or batch else uuid.uuid4().hex
    work_root = Path(profile.get("cli",{}).get("--working-directory") or root / "work")
    if not work_root.is_absolute(): raise ValueError("工作目录必须为绝对路径")
    work = Path(previous["work"]) if resume or batch else work_root / generation
    return {"path":str(output),"stale":stale,"skipped":skipped,"resume":resume,"signature":signature,"generation":generation,
            "work":str(work),"manifest":str(manifest),"variants":variants,"image":image,"resumable":resumable,"arguments":args, **({"batch":batch} if batch else {})}


def jasna_write_manifest(plan, state):
    path = Path(plan["manifest"]); path.parent.mkdir(parents=True,exist_ok=True)
    value = {key:plan[key] for key in ("path","signature","generation","work","resumable")}; value["state"]=state
    if plan.get("batch"): value["batch"] = plan["batch"]
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(value,ensure_ascii=True),encoding="utf-8");temporary.replace(path)


# Optional detector artifacts from Jasna v0.12.4 docs and their upstream release metadata.
JASNA_DETECTOR_DOWNLOADS = {
    "rfdetr-v6-large.onnx": ("https://github.com/Kruk2/jasna/releases/download/0.1/rfdetr-v6-large.onnx", 134609135,
                             "eb919d8c3d9675092941d27ae0e6d3a89e5584f61fa3bdd3e44e0a6cf46fea84"),
    "rfdetr-v6-large.pt": ("https://github.com/Kruk2/jasna/releases/download/0.1/rfdetr-v6-large.pt", 146006813,
                           "0b10cb7ba184fe6772359f599b1cf4088e37ff29f3cb1d2e7dca1fbdc9a1ad43"),
    "lada_vr_mosaic_detection_model_v2_accurate.pt": (
        "https://huggingface.co/zelefans/vrmr/resolve/0f65a21133335f9a4ec6fc5d7da8d3385bfdb8b1/lada_vr_mosaic_detection_model_v2_accurate.pt",
        90054557, "91fe7a48b0e9edf51361918c8a30f752c64511005e643343a7382d951f3fe0f8"),
    "lada_mosaic_detection_model_v4_fast.pt": (
        "https://huggingface.co/ladaapp/lada/resolve/404620fe2f6b72657b92f76e62af914c8b3ee686/lada_mosaic_detection_model_v4_fast.pt",
        5981796, "9a6b660d1d3e3797d39515e08b0e72fcc59815f38279faa7a4ab374ab2c1e3b4"),
}


def jasna_detection_catalog(profile):
    root = Path(profile["executable"]).parent / "model_weights"
    release = root.parent.name.lower()
    amd = "amd" in release or ("nvidia" not in release and any(root.glob("rfdetr-*.pt")) and not any(root.glob("rfdetr-*.onnx")))
    suffix = ".pt" if amd else ".onnx"
    filenames = {"rfdetr-v6": "rfdetr-v6" + suffix, "rfdetr-v6-large": "rfdetr-v6-large" + suffix,
                 "rfdetr-vr-v1": "rfdetr-vr-v1" + suffix, "lada-yolo-v4": "lada_mosaic_detection_model_v4_fast.pt",
                 "zelefans-vr-yolo-v2": "lada_vr_mosaic_detection_model_v2_accurate.pt"}
    catalog = []
    for name, filename in filenames.items():
        artifact = JASNA_DETECTOR_DOWNLOADS.get(filename)
        catalog.append({"name": name, "filename": filename, "path": str(root / filename),
                        "installed": (root / filename).is_file(), "size": artifact[1] if artifact else None,
                        "downloadUrl": artifact[0] if artifact else None,
                        "downloadPage": "https://github.com/Kruk2/jasna/releases"})
    return catalog


def jasna_download_detector(profile, cancel_path=None):
    model = next((entry for entry in jasna_detection_catalog(profile) if entry["name"] == profile.get("detector")), None)
    if model is None: raise ValueError("请选择可下载的检测模型")
    if model["installed"]: return {"path": model["path"], "log": "模型已安装", **jasna_models(profile)}
    artifact = JASNA_DETECTOR_DOWNLOADS.get(model["filename"])
    if not artifact: raise ValueError("此模型随官方安装包提供，请从官方安装包恢复模型文件")
    url, total, expected_hash = artifact
    target = Path(model["path"])
    target.parent.mkdir(parents=True, exist_ok=True)
    partial = target.with_name(target.name + "." + uuid.uuid4().hex + ".download")
    downloaded = 0
    phase = "connecting"
    finished = threading.Event()

    def check_cancel():
        if cancel_path and Path(cancel_path).exists(): raise RuntimeError("模型下载已取消")

    def report(speed):
        emit("status", json.dumps({"downloaded": downloaded, "total": total, "bytesPerSecond": speed, "phase": phase}))

    def report_progress():
        previous, previous_time = 0, time.monotonic()
        while not finished.wait(.5):
            now, current = time.monotonic(), downloaded
            report((current - previous) / (now - previous_time))
            previous, previous_time = current, now

    reporter = threading.Thread(target=report_progress)
    digest = hashlib.sha256()
    try:
        check_cancel()
        report(0)
        reporter.start()
        try:
            request = urllib.request.Request(url, headers={"User-Agent": "LLMChat/1.0"})
            with urllib.request.urlopen(request, timeout=30) as response, partial.open("wb") as output:
                phase = "downloading"
                while True:
                    check_cancel()
                    chunk = response.read(256 * 1024)
                    if not chunk: break
                    output.write(chunk)
                    digest.update(chunk)
                    downloaded += len(chunk)
        finally:
            finished.set()
            reporter.join()
        check_cancel()
        phase = "verifying"
        report(0)
        if downloaded != total or digest.hexdigest() != expected_hash: raise ValueError("模型下载不完整或校验失败，请重新下载")
        partial.replace(target)
    finally:
        partial.unlink(missing_ok=True)
    return {"path": str(target), "log": "模型下载完成", **jasna_models(profile)}


def jasna_models(profile):
    root = Path(profile["executable"]).parent / "model_weights"
    sd = root / "sd-15-jav"
    sd_missing = []
    if not any((sd/name).is_file() for name in ("sd15-200000.ckpt", "sd15-200000.ckpt.enc")): sd_missing.append("sd15-200000.ckpt.enc")
    if not (sd/"unet/config.json").is_file(): sd_missing.append("unet/config.json")
    models = [{"name":"SD 1.5","installed":not sd_missing,"missing":sd_missing,"path":str(sd),
               "downloadPage":"https://huggingface.co/Kruk2/sd-15-jav/tree/main"}]
    selected = profile.get("model","basicvsrpp")
    custom = profile.get("cli",{}).get("--restoration-model-path")
    custom_path = Path(custom) if custom else None
    if custom_path is not None and not custom_path.is_absolute(): custom_path = Path(profile["executable"]).parent / custom_path
    basic = custom_path if custom_path is not None and selected == "basicvsrpp" else root / "lada_mosaic_restoration_model_generic_v1.2.pth"
    models.append({"name":"BasicVSR++","installed":basic.is_file(),"missing":[] if basic.is_file() else [basic.name],
                   "path":str(basic),"downloadPage":"https://huggingface.co/ladaapp/lada/tree/3bfd69ffc21518bde80ba6b61696d51efd0a398b"})
    model = profile.get("model","ltx")
    suffix = {"ltx-basic":"-distill1","ltx":"-distill2","ltx-4step":"-distill4","ltx-8step":"-distill8","ltx-undistilled":""}.get(model,"-distill2")
    precision = "nvfp4" if profile.get("cli",{}).get("--ltx-fast") else "int8"
    encoder = profile.get("cli",{}).get("--ltx-vae-encoder") or "auto"
    decoder = profile.get("cli",{}).get("--ltx-vae-decoder") or "auto"
    if encoder == "auto": encoder = "half" if model == "ltx-basic" else "full"
    if decoder == "auto": decoder = "max" if model == "ltx-basic" else "full"
    names = [f"ltx-restore-alpha1{suffix}-{precision}.safetensors.enc", "vae.safetensors.enc", f"vae-decoder-{decoder}.safetensors.enc"]
    if encoder != "full": names.append(f"vae-encoder-{encoder}.safetensors.enc")
    ltx_directory = custom_path if custom_path is not None and str(selected).startswith("ltx") else root / "ltx-restore"
    missing = [name for name in names if not (ltx_directory/name).is_file()]
    models.append({"name":"LTX","installed":not missing,"missing":missing,"path":str(ltx_directory),
                   "downloadPage":"https://huggingface.co/Kruk2/ltx-restore/tree/0.12.1"})
    detector_names = set()
    known = {"lada_mosaic_detection_model_v4_fast":"lada-yolo-v4", "lada_mosaic_detection_model_v4":"lada-yolo-v4",
             "lada_mosaic_detection_model_v2":"lada-yolo-v2", "lada_vr_mosaic_detection_model_v2_accurate":"zelefans-vr-yolo-v2"}
    if root.is_dir():
        for path in root.iterdir():
            if path.is_file() and path.suffix.lower() in (".onnx",".pt"):
                if path.stem in known: detector_names.add(known[path.stem])
                elif "rfdetr" in path.stem.lower() or "yolo" in path.stem.lower(): detector_names.add(path.stem)
    catalog = jasna_detection_catalog(profile)
    return {"models":models,"directory":str(root),"detectionModels":sorted(detector_names),
            "detectionCatalog":catalog, "defaults":{"detectionBatchSize":8 if catalog[0]["filename"].endswith(".pt") else 4,
            "restorationPath":str(basic if selected == "basicvsrpp" else ltx_directory)}}


def jasna_queue_complete(profile):
    action, command = profile.get("action","none"), str(profile.get("command","")).strip()
    if action not in ("none","shutdown","command"): raise ValueError("无效的队列完成操作")
    if action == "command" and not command: raise ValueError("请填写队列完成后的命令")
    if action != "none":
        invocation = (["shutdown","/s","/t","0"] if os.name=="nt" else ["systemctl","poweroff"]) if action=="shutdown" else (["cmd.exe","/d","/s","/c",command] if os.name=="nt" else ["/bin/sh","-c",command])
        code,logs=run_jasna_command(invocation,Path(profile["executable"]).parent)
        if code: raise RuntimeError("队列完成操作失败。"+logs[-3000:])
    return {"path":"","paths":[],"log":"队列完成操作已执行"}


def jasna_preprocess_settings(profile):
    detection_mode=profile.get("detectionMode","off")
    if detection_mode not in ("off","detect","repair","mask-detect","mask-repair"):raise ValueError("自动检测处理方式无效")
    if detection_mode!="off":
        query=profile.get("queryRefine",True)
        if type(query) is not bool:raise ValueError("小查询补检需为布尔值")
        if profile.get("cli",{}).get("--device","cuda:0") not in ("cuda","cuda:0"):raise ValueError("自动检测补检当前支持首张NVIDIA GPU（cuda:0）")
        value={"mode":"automatic","detectionOnly":detection_mode in ("detect","mask-detect"),"queryRefine":query,"feather":32}
        if detection_mode.startswith("mask-"):
            raw=profile.get("preprocess") or {};value.update(maskGuided=True,queryRefine=False)
            for key,default,minimum in (("mosaicBlockSize",8,2),("mosaicRetryExpansion",16,1)):
                if type(raw.get(key,default)) is bool:raise ValueError(key+'需为整数')
                number=float(raw.get(key,default))
                if not np.isfinite(number) or not number.is_integer() or not minimum<=number<=128:raise ValueError(key+"超出允许整数范围")
                value[key]=int(number)
            value["version"]=2
        return value
    raw=profile.get("preprocess") or {}
    if not isinstance(raw,dict): raise ValueError("预处理配置无效")
    mode=raw.get("mode","none")
    if mode not in ("none","tiles","regions","hybrid","remosaic"): raise ValueError("请选择预处理方式")
    value={"mode":mode}
    if mode=="none": return value
    context=raw.get("context","grid" if mode=="remosaic" else "regions")
    if context not in ("regions","grid") or context=="grid" and mode not in ("regions","remosaic"):raise ValueError("请选择区域或网格候选上下文")
    fallback=raw.get("remosaicFallback",False)
    if not isinstance(fallback,bool):raise ValueError("弱框重打码补检需为布尔值")
    if fallback:
        if mode!="regions" or context!="regions" or raw.get("smallRegionRetry") or raw.get("gridRetry"):
            raise ValueError("弱框重打码补检使用已有框窗口，不能叠加小区域或网格补检")
        value["remosaicFallback"]=True
    if context=="grid" or mode=="remosaic":value["context"]=context
    defaults={"tileSize":1024,"overlap":128,"padding":96,"minimumSize":512,"feather":32,"mosaicBlockSize":8,"mosaicRetryExpansion":16,"fallbackExpansion":0}
    bounds={"tileSize":(256,2048),"overlap":(0,1024),"padding":(0,512),"minimumSize":(256,2048),"feather":(0,128),"mosaicBlockSize":(2,128),"mosaicRetryExpansion":(0,128),"fallbackExpansion":(0,128)}
    keys=("tileSize","overlap","feather") if mode=="tiles" else ("feather",) if context=="grid" else ("padding","minimumSize","feather")
    if mode=="remosaic":keys=(*keys,"mosaicBlockSize","mosaicRetryExpansion")
    if fallback:keys=(*keys,"mosaicBlockSize","fallbackExpansion")
    for key in keys:
        try:
            number=float(raw.get(key,defaults[key]))
            if not np.isfinite(number) or not number.is_integer() or not bounds[key][0]<=number<=bounds[key][1]: raise ValueError()
        except (ValueError,TypeError): raise ValueError("预处理 "+key+" 超出允许的整数范围") from None
        value[key]=int(number)
    if context=="grid":value.update(padding=96,minimumSize=256)
    if mode=="tiles" and (value["overlap"]*2>value["tileSize"] or value["feather"]*2>value["overlap"]):
        raise ValueError("重叠宽度不能超过分块尺寸的一半，融合宽度不能超过重叠宽度的一半")
    if not isinstance(raw.get("smallRegionRetry",False),bool):raise ValueError("小区域补检需为布尔值")
    if raw.get("smallRegionRetry") and context!="grid" and mode in ("regions","hybrid"):value["smallRegionRetry"]=True
    if not isinstance(raw.get("gridRetry",False),bool):raise ValueError("网格补检需为布尔值")
    if raw.get("gridRetry") and context!="grid" and mode in ("regions","hybrid"):value["gridRetry"]=True
    if raw.get("centered") is True and mode=="regions":value["centered"]=True
    return value


def jasna_preprocess_identity(profile):
    value=jasna_preprocess_settings(profile)
    if value["mode"]=="none": return None
    value["version"]=value.get("version",(4 if value.get("smallRegionRetry") else 3) if value["mode"]=="hybrid" else (3 if value.get("smallRegionRetry") else 2) if value["mode"]=="regions" else 1)
    if value.get("maskGuided"):value["regions"]=profile.get("imageRegions",[])
    if value.get("gridRetry"):value["version"]=5 if value["mode"]=="hybrid" else 4
    if value["mode"]=="regions" and value.get("context")=="grid":value["version"]=5
    if value["mode"]=="remosaic":value["version"]=2
    if value.get("remosaicFallback"):value["version"]=6
    if value["mode"] in ("regions","hybrid","remosaic"): value["regions"]=profile.get("imageRegions",[])
    return value


def jasna_region_boxes(size, regions):
    width,height=size
    boxes=[]
    for raw in regions:
        if not isinstance(raw,(tuple,list)) or len(raw)!=4 or not all(isinstance(v,(int,float)) and np.isfinite(v) for v in raw):
            raise ValueError("局部补修区域必须是四个有效坐标")
        left,top,right,bottom=raw
        if not 0<=left<right<=width or not 0<=top<bottom<=height:raise ValueError("局部补修区域超出图片范围")
        boxes.append((int(np.floor(left)),int(np.floor(top)),int(np.ceil(right)),int(np.ceil(bottom))))
    return boxes


def jasna_preprocess_rectangles(size, settings, regions):
    width,height=size
    if settings["mode"]=="tiles":
        tile,overlap=settings["tileSize"],settings["overlap"]
        def positions(length):
            if length<=tile:return [0]
            result=list(range(0,length-tile+1,tile-overlap))
            if result[-1]!=length-tile:result.append(length-tile)
            return result
        return [(x,y,min(x+tile,width),min(y+tile,height)) for y in positions(height) for x in positions(width)]
    if settings["mode"] not in ("regions","remosaic") or not regions:return [(0,0,width,height)]
    result=[]
    for left,top,right,bottom in jasna_region_boxes(size,regions):
        crop_width=min(width,max(settings["minimumSize"],right-left+2*settings["padding"]))
        crop_height=min(height,max(settings["minimumSize"],bottom-top+2*settings["padding"]))
        if settings.get("centered"):
            x=int(np.floor((left+right-crop_width)/2));y=int(np.floor((top+bottom-crop_height)/2))
        else:
            x=max(0,min(width-crop_width,int((left+right-crop_width)/2)))
            y=max(0,min(height-crop_height,int((top+bottom-crop_height)/2)))
        rect=(x,y,x+crop_width,y+crop_height)
        # Equal context windows still represent distinct target regions.
        result.append(rect)
    return result


def jasna_context_crop(original, rect):
    left,top,right,bottom=rect;width,height=original.size
    if 0<=left and 0<=top and right<=width and bottom<=height:return original.crop(rect)
    pixels=np.asarray(original)[max(0,top):min(height,bottom),max(0,left):min(width,right)]
    padded=np.pad(pixels,((max(0,-top),max(0,bottom-height)),(max(0,-left),max(0,right-width)),(0,0)),mode="reflect")
    return Image.fromarray(padded,"RGBA")


def jasna_blend_preprocessed(original, rectangles, generated, feather, regions=None, known_regions=None):
    source=np.asarray(original.convert("RGBA"))
    height,width=source.shape[:2]
    delta=np.zeros((height,width,3),np.float32);weights=np.zeros((height,width),np.float32)
    boxes=jasna_region_boxes(original.size,regions) if regions else []
    known=np.zeros((height,width),bool)
    for l,t,r,b in jasna_region_boxes(original.size,known_regions) if known_regions is not None else boxes:known[t:b,l:r]=True
    for index,(rect,path) in enumerate(zip(rectangles,generated)):
        left,top,right,bottom=rect
        with Image.open(path) as image:
            if image.size!=(right-left,bottom-top):raise ValueError("分块修复结果尺寸与裁块不一致")
            pixels=np.asarray(image.convert("RGB")).astype(np.float32)
        clipped_left,clipped_top=max(0,left),max(0,top)
        clipped_right,clipped_bottom=min(width,right),min(height,bottom)
        pixels=pixels[clipped_top-top:clipped_bottom-top,clipped_left-left:clipped_right-left]
        left,top,right,bottom=clipped_left,clipped_top,clipped_right,clipped_bottom
        before=source[top:bottom,left:right,:3].astype(np.float32)
        changed=np.any(pixels!=before,axis=2)&(source[top:bottom,left:right,3]>0)
        if boxes:
            l,t,r,b=boxes[index];xs=np.arange(left,right);ys=np.arange(top,bottom)
            wx=np.clip(1-np.maximum(np.maximum(l-xs,xs-r+1),0)/(feather+1),0,1)
            wy=np.clip(1-np.maximum(np.maximum(t-ys,ys-b+1),0)/(feather+1),0,1)
        else:
            wx=np.ones(right-left,np.float32);wy=np.ones(bottom-top,np.float32)
            fx=min(feather,len(wx)//2);fy=min(feather,len(wy)//2)
            if fx:
                ramp=np.linspace(0,1,fx,dtype=np.float32)
                if left>0:wx[:fx]*=ramp
                if right<width:wx[-fx:]*=ramp[::-1]
            if fy:
                ramp=np.linspace(0,1,fy,dtype=np.float32)
                if top>0:wy[:fy]*=ramp
                if bottom<height:wy[-fy:]*=ramp[::-1]
        weight=wy[:,None]*wx[None,:]*changed
        if boxes:
            own=(ys[:,None]>=t)&(ys[:,None]<b)&(xs[None,:]>=l)&(xs[None,:]<r)
            weight[known[top:bottom,left:right]&~own]=0
        delta[top:bottom,left:right]+=(pixels-before)*weight[:,:,None]
        weights[top:bottom,left:right]+=weight
    result=source.copy()
    result[:,:,:3]=np.clip(np.rint(source[:,:,:3].astype(np.float32)+delta/np.maximum(1,weights[:,:,None])),0,255).astype(np.uint8)
    return Image.fromarray(result,"RGBA")


def jasna_remosaic_image(original, regions, block_size):
    """Average-colour square pixelation of an immutable original, never a checkerboard."""
    boxes=jasna_region_boxes(original.size,regions)
    if not boxes:raise ValueError("蒙版区域重新打码需要已有蒙版，请在源数据集准备蒙版")
    result=original.copy()
    try:
        for left,top,right,bottom in boxes:
            with original.crop((left,top,right,bottom)).convert("RGB") as crop:
                size=(max(1,int(np.ceil(crop.width/block_size))),max(1,int(np.ceil(crop.height/block_size))))
                small=crop.resize(size,Image.Resampling.BOX)
                try:
                    pixelated=small.resize(crop.size,Image.Resampling.NEAREST)
                    try:result.paste(pixelated,(left,top))
                    finally:pixelated.close()
                finally:small.close()
        alpha=original.getchannel("A")
        try:result.putalpha(alpha)
        finally:alpha.close()
        return result
    except Exception:
        result.close();raise


def jasna_remove_temporary_mosaic(original, staged, generated):
    """Publish only official RGB changes; preprocessing alone is not a restoration."""
    with Image.open(staged) as image:before=np.asarray(image.convert("RGB"))
    with Image.open(generated) as image:after=np.asarray(image.convert("RGB"))
    source=np.asarray(original.convert("RGBA"))
    if before.shape!=source[:,:,:3].shape or after.shape!=before.shape:raise ValueError("重新打码结果尺寸与原图不一致")
    changed=np.any(after!=before,axis=2)&(source[:,:,3]>0)
    result=source.copy();result[:,:,:3][changed]=after[changed]
    return Image.fromarray(result,"RGBA")


def jasna_preserve_image_alpha(source, paths):
    """Native Jasna writes RGB; retain source transparency at image publication."""
    with Image.open(source) as image:original=ImageOps.exif_transpose(image).convert("RGBA")
    try:
        before=np.asarray(original)
        if before[:,:,3].min()==255:return
        visible=before[:,:,3]>0
        for path in paths:
            path=Path(path)
            with Image.open(path) as generated:
                result=paste_selected(original,generated,visible)
                unchanged=np.array_equal(np.asarray(result),np.asarray(generated.convert("RGBA")))
                metadata={key:generated.info[key] for key in ("icc_profile",) if key in generated.info}
            try:
                if unchanged:continue
                temporary=path.with_name("."+path.name+".alpha-"+uuid.uuid4().hex+".tmp")
                try:result.save(temporary,"PNG",**metadata);temporary.replace(path)
                finally:temporary.unlink(missing_ok=True)
            finally:result.close()
    finally:original.close()


def jasna_output_report(profile, paths):
    """Keep legacy visible changes plus the RGB meanAbs/strict >8 comparator."""
    with Image.open(profile["input"]) as image:original=ImageOps.exif_transpose(image).convert("RGBA")
    before=np.asarray(original);visible=before[:,:,3]>0
    boxes=jasna_region_boxes(original.size,profile.get("imageRegions",[]))
    known=np.zeros(visible.shape,bool)
    for l,t,r,b in boxes:known[t:b,l:r]=True
    settings=jasna_preprocess_settings(profile)
    crops=jasna_preprocess_rectangles(original.size,settings,boxes) if boxes and settings["mode"] in ("regions","remosaic") and settings.get("context")!="grid" else []
    variants=[];unchanged=True
    for index,path in enumerate(paths):
        with Image.open(path) as output:
            if output.size!=original.size:raise ValueError("Jasna 结果尺寸与原图不一致")
            after=np.asarray(output.convert("RGB"))
        difference=np.abs(after.astype(np.int16)-before[:,:,:3].astype(np.int16))
        changed=np.any(difference>0,axis=2)&visible
        unchanged=unchanged and not bool(difference.any())
        rows=[]
        for region,(l,t,r,b) in enumerate(boxes):
            pixels=int(visible[t:b,l:r].sum());count=int(changed[t:b,l:r].sum())
            row={"index":region,"box":[l,t,r,b],"pixels":pixels,"changedPixels":count,"changedRatio":count/pixels if pixels else 0,
                 "meanAbsoluteDifference":float(difference[t:b,l:r][visible[t:b,l:r]].mean()) if pixels else 0,
                 "meanAbs":float(difference[t:b,l:r].mean()),"changedFrac":float(np.any(difference[t:b,l:r]>8,axis=2).mean()),
                 "state":"changed" if difference[t:b,l:r].any() else "unchanged"}
            if crops:row["crop"]=list(crops[region])
            rows.append(row)
        variants.append({"index":index,"outsideChangedPixels":int((changed&~known).sum()),"regions":rows})
    original.close()
    result={"unchanged":bool(unchanged)}
    if boxes:
        changed_count=sum(row["state"]=="changed" for variant in variants for row in variant["regions"])
        total=len(boxes)*len(variants)
        result["repair"]={"state":"unchanged" if not changed_count else "changed" if changed_count==total else "partial",
                          "changed":changed_count,"total":total,"variants":variants,"metricVersion":"rgb-diff8-v1"}
    return result


def jasna_merge_retry(source, baseline, retry, regions, eligible, feather):
    """Add retry changes only where all preceding stages left pixels untouched."""
    with Image.open(source) as image:original=np.asarray(ImageOps.exif_transpose(image).convert("RGBA"))
    with Image.open(baseline) as image:before=np.asarray(image.convert("RGBA"))
    with Image.open(retry) as image:after=np.asarray(image.convert("RGB"))
    if before.shape!=original.shape or after.shape!=original[:,:,:3].shape:raise ValueError("补检结果尺寸与原图不一致")
    height,width=original.shape[:2];known=np.zeros((height,width),bool);core=known.copy();allowed=known.copy()
    boxes=jasna_region_boxes((width,height),regions)
    for index,(l,t,r,b) in enumerate(boxes):
        known[t:b,l:r]=True
        if index in eligible:
            core[t:b,l:r]=True
            allowed[max(0,t-feather):min(height,b+feather),max(0,l-feather):min(width,r+feather)]=True
    changed_before=np.any(before[:,:,:3]!=original[:,:,:3],axis=2)
    changed_after=np.any(after!=original[:,:,:3],axis=2)
    apply=allowed&(~known|core)&~changed_before&changed_after&(original[:,:,3]>0)
    result=before.copy();result[:,:,:3][apply]=after[apply];result[:,:,3]=original[:,:,3]
    return Image.fromarray(result,"RGBA")


def jasna_grid_candidates(original):
    """Pixel-grid proposals equivalent to frontend scanMosaicPixels; not confirmed detections."""
    pixels=np.asarray(original.convert("RGBA"));height,width=pixels.shape[:2]
    rgb=pixels[:,:,:3].astype(np.int16);alpha=pixels[:,:,3]
    across=np.abs(rgb[:,1:]-rgb[:,:-1]).sum(axis=2).astype(np.float64)/3
    across[(alpha[:,1:]<64)|(alpha[:,:-1]<64)]=0
    down=np.abs(rgb[1:]-rgb[:-1]).sum(axis=2).astype(np.float64)/3
    down[(alpha[1:]<64)|(alpha[:-1]<64)]=0
    boxes=[]
    passes=(
        dict(tile=64,minimum=48,stride=32,sample=4,first=4,last=24,tolerance=0,strong=10,mean=14,contrast=10,ratio=3.2),
        dict(tile=32,minimum=24,stride=8,sample=2,first=3,last=14,tolerance=2,strong=4,mean=6,contrast=4,ratio=2.9))
    def total(edges,p):
        maximum=float(edges.max())
        return float(np.cumsum(edges)[-1]) if np.count_nonzero(edges>=p["strong"])>=3 and maximum>=p["mean"] and maximum>=p["ratio"]*max(3,float(edges.min())) else 0.
    def periodic(edges,amount,period,p):
        for phase in range(period):
            values=edges[phase::period];count=len(values)
            if count<3 or np.count_nonzero(values>=p["strong"])*4<count*3:continue
            subtotal=float(np.cumsum(values)[-1]);mean=subtotal/count
            if mean<p["mean"]:continue
            elsewhere=(amount-subtotal)/(len(edges)-count)
            if mean-elsewhere>=p["contrast"] and mean/max(3,elsewhere)>=p["ratio"]:return True
        return False
    for p in passes:
        if min(width,height)<p["minimum"]:continue
        size=min(p["tile"],width,height);edge_count=size-1;step=p["sample"];samples=(size+step-1)//step
        stride=min(size//2,p["stride"])
        xs=list(range(0,width-size,stride))+[width-size]
        ys=list(range(0,height-size,stride))+[height-size]
        previous=-size;horizontal=np.zeros(width-1,np.float64)
        for y in ys:
            shift=(y-previous)/step
            if previous>=0 and shift.is_integer() and shift*2<samples:
                for row in range(previous,y,step):horizontal-=across[row];horizontal+=across[row+size]
            else:
                horizontal.fill(0)
                for offset in range(0,size,step):horizontal+=across[y+offset]
            previous=y;strip=horizontal/samples
            for x in xs:
                if p["tolerance"] and any(l<=x and t<=y and r>=x+size and b>=y+size for l,t,r,b in boxes):continue
                edges=strip[x:x+edge_count];amount=total(edges,p)
                if not amount:continue
                vertical=None;vertical_total=0.
                for period in range(p["first"],p["last"]+1):
                    if not periodic(edges,amount,period,p):continue
                    if vertical is None:
                        vertical=np.zeros(edge_count,np.float64)
                        for offset in range(0,size,step):vertical+=down[y:y+edge_count,x+offset]
                        vertical/=samples;vertical_total=total(vertical,p)
                    if not vertical_total:break
                    if any(periodic(vertical,vertical_total,other,p) for other in range(max(p["first"],period-p["tolerance"]),min(p["last"],period+p["tolerance"])+1)):
                        candidate=[x,y,x+size,y+size];index=0
                        while index<len(boxes):
                            l,t,r,b=boxes[index]
                            if l<candidate[2] and r>candidate[0] and t<candidate[3] and b>candidate[1]:
                                candidate=[min(l,candidate[0]),min(t,candidate[1]),max(r,candidate[2]),max(b,candidate[3])]
                                boxes.pop(index);index=0
                            else:index+=1
                        boxes.append(candidate);break
    return boxes



def jasna_context_plan(original, settings, regions):
    boxes=jasna_region_boxes(original.size,regions)
    if settings["mode"]=="remosaic" and not boxes:raise ValueError("蒙版区域重新打码需要已有蒙版，请在源数据集准备蒙版")
    if settings.get("context")=="grid":
        candidates=jasna_grid_candidates(original);plan=[]
        for index,box in enumerate(boxes):
            for candidate in candidates:
                if max(box[0],candidate[0])<min(box[2],candidate[2]) and max(box[1],candidate[1])<min(box[3],candidate[3]):
                    rectangle=jasna_preprocess_rectangles(original.size,{"mode":"regions","padding":96,"minimumSize":256},[candidate])[0]
                    plan.append({"rectangle":list(rectangle),"regionIndex":index,"box":list(box)})
        return plan
    rectangles=jasna_preprocess_rectangles(original.size,settings,regions)
    localized=settings["mode"] in ("regions","remosaic") and bool(boxes)
    return [{"rectangle":list(rect),"regionIndex":index if localized else None,"box":list(boxes[index]) if localized else None} for index,rect in enumerate(rectangles)]


def jasna_grid_retry_batch(entries, *, on_item=None, on_progress=None):
    """Confirm original-image grid proposals with official v6; preserve all prior RGB changes."""
    outcomes={};pending={};by_id={entry["id"]:entry for entry in entries}
    def complete(identifier,result):
        outcomes[identifier]=result
        if on_item:on_item(identifier,result)
    def baseline_ready(identifier,result):
        if result.get("error"):complete(identifier,result);return
        entry=by_id[identifier];profile=entry["profile"]
        if not jasna_preprocess_settings(profile).get("gridRetry"):complete(identifier,result);return
        try:
            report=jasna_output_report(profile,result["paths"])
            if result.get("repair") and report.get("repair"):report["repair"]={**result["repair"],**report["repair"]}
            result={**result,**report}
            remaining=[[row["index"] for row in variant["regions"] if row["changedFrac"]<=.01]
                       for variant in report.get("repair",{}).get("variants",[])]
            weak=sorted({index for variant in remaining for index in variant})
            if not weak:complete(identifier,result);return
            if on_progress:on_progress(identifier,"扫描原图网格候选",phase="网格候选扫描")
            started=time.monotonic()
            with Image.open(entry["input"]) as image:original=ImageOps.exif_transpose(image).convert("RGBA")
            try:
                boxes=jasna_region_boxes(original.size,profile.get("imageRegions",[]))
                candidates=jasna_grid_candidates(original)
            finally:original.close()
            def intersects(a,b):return max(a[0],b[0])<min(a[2],b[2]) and max(a[1],b[1])<min(a[3],b[3])
            candidates=[candidate for candidate in candidates if any(intersects(candidate,boxes[index]) for index in weak)]
            eligible={index for index in weak if any(intersects(candidate,boxes[index]) for candidate in candidates)}
            remaining=[[index for index in variant if index in eligible] for variant in remaining]
            if not candidates:
                complete(identifier,{**result,"log":result.get("log","")+"\n网格未发现与弱响应框相交的候选，保持待复核"})
                return
            pending[identifier]={"entry":entry,"base":result,"report":report,"remaining":remaining,"indices":sorted(eligible),
                                 "candidates":candidates,"scanMs":round((time.monotonic()-started)*1000)}
        except Exception as error:complete(identifier,{**result,"error":"网格候选扫描失败："+str(error)})
    baseline_entries=[{**entry,"profile":{**entry["profile"],"preprocess":{**entry["profile"].get("preprocess",{}),"gridRetry":False}}} for entry in entries]
    jasna_preprocess_batch(baseline_entries,on_item=baseline_ready,on_progress=on_progress)
    if not pending:return outcomes
    state=jasna_state_directory(entries[0]["profile"]);state.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="grid-retry-",dir=state) as directory:
        root=Path(directory);retries=[]
        for identifier,item in pending.items():
            entry=item["entry"];profile=entry["profile"]
            retries.append({**entry,"output":str(root/(str(len(retries))+".png")),"profile":{**profile,
                "cli":{**{key:value for key,value in profile.get("cli",{}).items() if key!="--detection-model-path"},"--detection-model":"rfdetr-v6","--detection-score-threshold":"0.25"},
                "preprocess":{**profile["preprocess"],"mode":"regions","minimumSize":256,"padding":96,
                              "centered":False,"smallRegionRetry":False,"gridRetry":False},
                "imageRegions":item["candidates"]}})
            emit("status",Path(entry["input"]).name+" · 网格v6补检，候选 "+str(len(item["candidates"]))+" 个，框 "+", ".join(str(i+1) for i in item["indices"]),sys.__stdout__)
        started=time.monotonic()
        def retry_ready(identifier,result):
            item=pending[identifier];entry=item["entry"];base=item["base"]
            final={**base,"log":base.get("log","")+"\n网格候选→官方v6确认补检：\n"+result.get("log","")}
            attempt={"kind":"grid-v6","detector":"rfdetr-v6","threshold":.25,"minimumSize":256,"padding":96,
                     "regionIndices":item["indices"],"candidateBoxes":item["candidates"],"scanMs":item["scanMs"],"error":result.get("error")}
            staged=[]
            try:
                if result.get("error"):raise RuntimeError(result["error"])
                if len(result["paths"])!=len(base["paths"]):raise ValueError("网格补检结果变体数量不一致")
                for variant,(before,after) in enumerate(zip(base["paths"],result["paths"])):
                    merged=jasna_merge_retry(entry["input"],before,after,entry["profile"].get("imageRegions",[]),item["remaining"][variant],
                                             jasna_preprocess_settings(entry["profile"])["feather"])
                    target=Path(before);temporary=target.with_name("."+target.name+"."+uuid.uuid4().hex+".tmp")
                    staged.append((temporary,target))
                    try:merged.save(temporary,"PNG")
                    finally:merged.close()
                for temporary,target in staged:temporary.replace(target)
                final.update(jasna_output_report(entry["profile"],base["paths"]))
            except Exception as error:
                final["error"]="网格v6补检失败，保留此前结果："+str(error);attempt["error"]=str(error)
            finally:
                for temporary,_ in staged:temporary.unlink(missing_ok=True)
            previous=base.get("repair",{})
            if "repair" in final:
                final["repair"]={**previous,**final["repair"],"attempts":[*previous.get("attempts",[]),attempt],
                                 "gridBaseline":item["report"].get("repair"),"baselinePreserved":True,
                                 "phaseTimings":{**previous.get("phaseTimings",{}),"gridMs":round((time.monotonic()-started)*1000)}}
            complete(identifier,final)
        def progress(identifier,detail,**values):
            if on_progress:on_progress(identifier,detail,**{**values,"phase":"网格v6补检"})
        jasna_preprocess_batch_once(retries,on_item=retry_ready,on_progress=progress)
    return outcomes


def jasna_remosaic_batch(entries, *, original_first=False, on_item=None, on_progress=None):
    """Weak-response retry changes temporary masks, keeping the first pass context windows."""
    state=jasna_state_directory(entries[0]["profile"]);state.mkdir(parents=True,exist_ok=True)
    outcomes={};pending={};by_id={entry["id"]:entry for entry in entries}
    def complete(entry,result):
        outcomes[entry["id"]]=result
        if on_item:on_item(entry["id"],result)
    def progress(phase):
        return (lambda identifier,detail,**values:on_progress(identifier,detail,**{**values,"phase":phase})) if on_progress else None
    with tempfile.TemporaryDirectory(prefix="remosaic-",dir=state) as directory:
        root=Path(directory)
        def first_ready(identifier,result):
            entry=by_id[identifier]
            if result.get("error"):complete(entry,result);return
            report=jasna_output_report(entry["profile"],result["paths"])
            remaining=[sorted(row["index"] for row in variant["regions"] if row["changedFrac"]<=.01) for variant in report.get("repair",{}).get("variants",[])]
            indices=sorted({index for variant in remaining for index in variant})
            base={**result,**report}
            if original_first and indices:
                # Keep an immutable first pass: final outputs are replaced by retry merging.
                saved_root=state/"region-baselines";saved_root.mkdir(exist_ok=True)
                saved=[]
                for index,path in enumerate(base["paths"]):
                    target=saved_root/(str(list(by_id).index(identifier))+f"-{index}.png")
                    shutil.copy2(path,target);saved.append(str(target))
                base["regionBaseline"]={"path":saved[0],"paths":saved,"contextCrops":base["contextCrops"],"log":base.get("log","")}
            if not indices or (not original_first and not jasna_preprocess_settings(entry["profile"])["mosaicRetryExpansion"]):complete(entry,base)
            else:pending[identifier]={"entry":entry,"base":base,"remaining":remaining,"indices":indices}
        initial=[{**entry,"profile":{**entry["profile"],"preprocess":{**entry["profile"]["preprocess"],"remosaicFallback":False}}} for entry in entries] if original_first else entries
        fresh=[]
        for entry in initial:
            saved=entry["profile"].get("baseline") if original_first else None
            if not saved:fresh.append(entry);continue
            try:
                paths=saved.get("paths") or ([saved["path"]] if saved.get("path") else [])
                if len(paths)!=entry["count"] or not all(Path(path).is_file() for path in paths) or "contextCrops" not in saved:
                    raise ValueError("复用的已有框首轮结果缺失，请关闭结果复用后重新运行")
                targets=jasna_variant_paths(Path(entry["output"]),entry["count"])
                for path,target in zip(paths,targets):
                    target.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(path,target)
                if on_progress:on_progress(entry["id"],"使用同任务相同参数的已有框首轮结果",phase="已有框首轮复用")
                first_ready(entry["id"],{"path":str(targets[0]),"paths":[str(path) for path in targets],"contextCrops":saved["contextCrops"],
                    "regionBaselineReused":True,"log":"复用已有框首轮结果\n"+saved.get("log","")})
            except Exception as error:complete(entry,{"error":str(error)})
        if fresh:jasna_preprocess_batch_once(fresh,on_item=first_ready,on_progress=progress("已有框原图处理" if original_first else "蒙版重新打码"))
        retries=[]
        for identifier,item in pending.items():
            entry=item["entry"];settings=jasna_preprocess_settings(entry["profile"]);expansion=settings["fallbackExpansion"] if original_first else settings["mosaicRetryExpansion"]
            with Image.open(entry["input"]) as image:width,height=ImageOps.exif_transpose(image).size
            original=jasna_region_boxes((width,height),entry["profile"].get("imageRegions",[]))
            boxes=[[max(0,l-expansion),max(0,t-expansion),min(width,r+expansion),min(height,b+expansion)]
                   for index,(l,t,r,b) in enumerate(original) if index in item["indices"]]
            plan=[crop for crop in item["base"]["contextCrops"] if crop["regionIndex"] in item["indices"]]
            if not plan:
                complete(entry,item["base"]);continue
            item["retryCrops"]=plan
            retry_profile={**entry["profile"],"preprocess":{**entry["profile"]["preprocess"],"mode":"remosaic","context":"regions",
                "remosaicFallback":False,"smallRegionRetry":False,"gridRetry":False,"mosaicRetryExpansion":0}} if original_first else entry["profile"]
            retries.append({**entry,"profile":retry_profile,"output":str(root/(str(list(by_id).index(identifier))+".png")),"cropPlan":plan,"mosaicRegions":boxes})
        retry_started=time.monotonic()
        def retry_ready(identifier,result):
            item=pending[identifier];entry=item["entry"];base=item["base"];settings=jasna_preprocess_settings(entry["profile"])
            expansion=settings["fallbackExpansion"] if original_first else settings["mosaicRetryExpansion"]
            stage="已有框弱响应重打码补检" if original_first else "外扩重新打码补检"
            final={**base,"log":base.get("log","")+"\n"+stage+"：\n"+result.get("log","")}
            staged=[]
            try:
                if result.get("error"):raise RuntimeError(result["error"])
                if len(result["paths"])!=len(base["paths"]):raise ValueError("重新打码补检的变体数量不一致")
                for variant,(before,after) in enumerate(zip(base["paths"],result["paths"])):
                    merged=jasna_merge_retry(entry["input"],before,after,entry["profile"].get("imageRegions",[]),item["remaining"][variant],jasna_preprocess_settings(entry["profile"])["feather"])
                    target=Path(before);temporary=target.with_name("."+target.name+"."+uuid.uuid4().hex+".tmp")
                    staged.append((temporary,target))
                    try:merged.save(temporary,"PNG")
                    finally:merged.close()
                for temporary,target in staged:temporary.replace(target)
                final.update(jasna_output_report(entry["profile"],base["paths"]))
            except Exception as error:final["error"]=stage+"失败，保留此前结果："+str(error)
            finally:
                for temporary,_ in staged:temporary.unlink(missing_ok=True)
            if "repair" in final:final["repair"]={**final["repair"],("fallbackBaseline" if original_first else "remosaicBaseline"):base.get("repair"),"baselinePreserved":True,
                "phaseTimings":{**base.get("repair",{}).get("phaseTimings",{}),"remosaicMs":round((time.monotonic()-retry_started)*1000)},
                "attempts":[{"kind":"region-remosaic" if original_first else "remosaic-expanded","blockSize":settings["mosaicBlockSize"],"expansion":expansion,"regionIndices":item["indices"],"contextCrops":item["retryCrops"],"error":final.get("error")}]}
            complete(entry,final)
        if retries:jasna_preprocess_batch_once(retries,on_item=retry_ready,on_progress=progress("已有框弱响应重打码补检" if original_first else "外扩重新打码补检"))
    return outcomes


def jasna_hybrid_batch(entries, *, on_item=None, on_progress=None):
    outcomes={};pending={};timings={};state=jasna_state_directory(entries[0]["profile"]);state.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="hybrid-",dir=state) as directory:
        root=Path(directory)
        def finish(entry,paths,baseline,attempts,logs,error=None):
            try:
                targets=jasna_variant_paths(Path(entry["output"]),entry["count"])
                for source,target in zip(paths,targets):
                    target.parent.mkdir(parents=True,exist_ok=True);temporary=target.with_name("."+target.name+"."+uuid.uuid4().hex+".tmp")
                    try:shutil.copy2(source,temporary);temporary.replace(target)
                    finally:temporary.unlink(missing_ok=True)
                result={"path":str(targets[0]),"paths":[str(path) for path in targets],"log":logs,
                        "baselineReused":bool(entry["profile"].get("baseline")),**jasna_output_report(entry["profile"],targets)}
                if "repair" in result:
                    result["repair"].update(baseline=baseline.get("repair"),attempts=attempts,baselinePreserved=True,phaseTimings=timings)
                if error:result["error"]=error
            except Exception as failure:result={"error":str(failure),"log":logs}
            outcomes[entry["id"]]=result
            if on_item:on_item(entry["id"],result)
        def missing(report):
            return [sorted(row["index"] for row in variant["regions"] if not row["meanAbs"] and not row["changedFrac"]) for variant in report.get("repair",{}).get("variants",[])]
        by_id={entry["id"]:entry for entry in entries}
        def baseline_ready(identifier,result):
            entry=by_id[identifier]
            if result.get("error"):
                outcomes[identifier]=result
                if on_item:on_item(identifier,result)
                return
            report=jasna_output_report(entry["profile"],result["paths"]);remaining=missing(report)
            indices=sorted({index for variant in remaining for index in variant})
            emit("status",Path(entry["input"]).name+" · 整图结束，未改动框 "+str(len(indices))+" 个",sys.__stdout__)
            if not indices:finish(entry,result["paths"],report,[],"整图阶段：\n"+result["log"])
            else:pending[identifier]={"entry":entry,"paths":result["paths"],"baseline":report,"remaining":remaining,"attempts":[],"log":"整图阶段：\n"+result["log"]}
        baseline_entries=[{**entry,"output":str(root/"baseline"/(str(index)+".png")),
                           "profile":{**entry["profile"],"preprocess":{"mode":"none"}}} for index,entry in enumerate(entries)]
        def stage_progress(phase):
            return (lambda identifier,detail,**values:on_progress(identifier,detail,**{**values,"phase":phase})) if on_progress else None
        stage_started=time.monotonic();fresh=[]
        for entry in baseline_entries:
            saved=entry["profile"].get("baseline")
            if not saved:
                fresh.append(entry);continue
            try:
                paths=saved.get("paths") or ([saved["path"]] if saved.get("path") else [])
                if len(paths)!=entry["count"] or not all(Path(path).is_file() for path in paths):
                    raise ValueError("复用的整图结果缺失，请关闭整图复用后重新运行")
                if on_progress:on_progress(entry["id"],"使用同任务的相同参数整图结果",phase="整图复用")
                baseline_ready(entry["id"],{**saved,"paths":paths,"log":"复用整图结果\n"+saved.get("log","")})
            except Exception as error:baseline_ready(entry["id"],{"error":str(error)})
        if fresh:jasna_preprocess_batch(fresh,on_item=baseline_ready,on_progress=stage_progress("整图处理"))
        timings["wholeMs"]=round((time.monotonic()-stage_started)*1000)
        # One crop retry at the configured threshold; unresolved regions stay for review.
        phase_entries=[]
        for identifier,item in pending.items():
            entry=item["entry"];value=jasna_values(entry["profile"]).get("--detection-score-threshold")
            indices=sorted({index for variant in item["remaining"] for index in variant})
            item["attempts"].append({"threshold":float(value) if value is not None else None,"regionIndices":indices,"centered":False})
            emit("status",Path(entry["input"]).name+" · 逐框补检，仅处理框 "+", ".join(str(i+1) for i in indices),sys.__stdout__)
            profile={**entry["profile"],"preprocess":{**entry["profile"].get("preprocess",{}),"mode":"regions","centered":False,"smallRegionRetry":False},
                     "imageRegions":[entry["profile"]["imageRegions"][index] for index in indices]}
            phase_entries.append({**entry,"profile":profile,"output":str(root/"retry"/(str(len(phase_entries))+".png"))})
        def retry_ready(identifier,result):
            item=pending[identifier];entry=item["entry"];logs=item["log"]+"\n逐框补检：\n"+result.get("log","")
            if result.get("error"):
                finish(entry,item["paths"],item["baseline"],item["attempts"],logs,"逐框补检失败，保留此前结果："+result["error"])
                return
            paths=[]
            try:
                for variant,(base,retry) in enumerate(zip(item["paths"],result["paths"])):
                    target=root/"merged"/(str(list(by_id).index(identifier))+"-"+str(variant)+".png");target.parent.mkdir(parents=True,exist_ok=True)
                    merged=jasna_merge_retry(entry["input"],base,retry,entry["profile"].get("imageRegions",[]),item["remaining"][variant],
                                             jasna_preprocess_settings(entry["profile"])["feather"])
                    merged.save(target,"PNG");merged.close();paths.append(str(target))
                finish(entry,paths,item["baseline"],item["attempts"],logs)
            except Exception as failure:
                finish(entry,item["paths"],item["baseline"],item["attempts"],logs,str(failure))
        if phase_entries:
            stage_started=time.monotonic();jasna_preprocess_batch(phase_entries,on_item=retry_ready,on_progress=stage_progress("逐框补检"))
            timings["retryMs"]=round((time.monotonic()-stage_started)*1000)
    return outcomes


def jasna_small_region_batch(entries, *, on_item=None, on_progress=None):
    """Append one smaller-context attempt for weak small regions, never replacing prior changes."""
    outcomes={};pending={};by_id={entry["id"]:entry for entry in entries}
    def complete(identifier,result):
        outcomes[identifier]=result
        if on_item:on_item(identifier,result)
    def baseline_ready(identifier,result):
        if result.get("error"):complete(identifier,result);return
        entry=by_id[identifier];profile=entry["profile"];settings=jasna_preprocess_settings(profile)
        try:
            paths=result["paths"];report=jasna_output_report(profile,paths)
            with Image.open(entry["input"]) as image:size=ImageOps.exif_transpose(image).size
            boxes=jasna_region_boxes(size,profile.get("imageRegions",[]))
            normal=jasna_preprocess_rectangles(size,{**settings,"mode":"regions"},boxes)
            smaller=jasna_preprocess_rectangles(size,{**settings,"mode":"regions","minimumSize":256},boxes)
            remaining=[[row["index"] for row in variant["regions"]
                        if max(boxes[row["index"]][2]-boxes[row["index"]][0],boxes[row["index"]][3]-boxes[row["index"]][1])<=96
                        and row["changedFrac"]<=.01 and normal[row["index"]]!=smaller[row["index"]]]
                       for variant in report.get("repair",{}).get("variants",[])]
            indices=sorted({index for variant in remaining for index in variant}) if settings.get("smallRegionRetry") else []
            if not indices:
                if result.get("repair") and report.get("repair"):report["repair"]={**result["repair"],**report["repair"]}
                complete(identifier,{**result,**report});return
            pending[identifier]={"entry":entry,"base":result,"report":report,"remaining":remaining,"indices":indices}
        except Exception as error:complete(identifier,{**result,"error":str(error)})
    jasna_preprocess_batch_once(entries,on_item=baseline_ready,on_progress=on_progress)
    if not pending:return outcomes
    state=jasna_state_directory(entries[0]["profile"]);state.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="small-region-",dir=state) as directory:
        root=Path(directory);retry_entries=[]
        for identifier,item in pending.items():
            entry=item["entry"];profile=entry["profile"]
            retry_entries.append({**entry,"output":str(root/(str(len(retry_entries))+".png")),"profile":{**profile,
                "preprocess":{**profile["preprocess"],"mode":"regions","minimumSize":256,"smallRegionRetry":False},
                "imageRegions":[profile["imageRegions"][index] for index in item["indices"]]}})
            emit("status",Path(entry["input"]).name+" · 小区域256补检，框 "+", ".join(str(index+1) for index in item["indices"]),sys.__stdout__)
        started=time.monotonic()
        def retry_ready(identifier,result):
            item=pending[identifier];entry=item["entry"];base=item["base"];paths=base["paths"]
            final={**base,"log":base.get("log","")+"\n小区域256补检：\n"+result.get("log","")}
            attempt={"kind":"small-region","minimumSize":256,"regionIndices":item["indices"],"error":result.get("error")}
            staged=[]
            try:
                if result.get("error"):raise RuntimeError(result["error"])
                if len(result["paths"])!=len(paths):raise ValueError("小区域补检结果变体数量不一致")
                for variant,(before,after) in enumerate(zip(paths,result["paths"])):
                    merged=jasna_merge_retry(entry["input"],before,after,entry["profile"].get("imageRegions",[]),item["remaining"][variant],
                                             jasna_preprocess_settings(entry["profile"])["feather"])
                    target=Path(before);temporary=target.with_name("."+target.name+"."+uuid.uuid4().hex+".tmp")
                    staged.append((temporary,target))
                    try:merged.save(temporary,"PNG")
                    finally:merged.close()
                for temporary,target in staged:temporary.replace(target)
                final.update(jasna_output_report(entry["profile"],paths))
            except Exception as error:
                final["error"]="小区域补检失败，保留此前结果："+str(error);attempt["error"]=str(error)
            finally:
                for temporary,target in staged:temporary.unlink(missing_ok=True)
            previous=base.get("repair",{})
            if "repair" in final:
                final["repair"]={**previous,**final["repair"],"attempts":[*previous.get("attempts",[]),attempt],
                                 "smallRegionBaseline":item["report"].get("repair"),"baselinePreserved":True,
                                 "phaseTimings":{**previous.get("phaseTimings",{}),"smallRegionMs":round((time.monotonic()-started)*1000)}}
            complete(identifier,final)
        def progress(identifier,detail,**values):
            if on_progress:on_progress(identifier,detail,**{**values,"phase":"小区域256补检"})
        jasna_preprocess_batch_once(retry_entries,on_item=retry_ready,on_progress=progress)
    return outcomes


@contextlib.contextmanager
def jasna_detection_engine(profile):
    """Load only the versioned sources shipped by this application, not repository files."""
    expected=("scripts/jasna-auto-detect.py","scripts/jasna-detect-eval.py","scripts/jasna-query-refine.py","scripts/jasna-trt-parity.py","frontend/src-tauri/src/scheme_test.py")
    if any(not isinstance(JASNA_DETECTION_SOURCES.get(path),str) for path in expected):raise ValueError("自动检测模块未随程序加载，请更新程序")
    state=jasna_state_directory(profile);state.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="detection-runtime-",dir=state) as folder:
        root=Path(folder)
        for relative in expected:
            path=root/relative;path.parent.mkdir(parents=True,exist_ok=True);path.write_text(JASNA_DETECTION_SOURCES[relative],encoding="utf-8")
        def module(name,path):
            spec=importlib.util.spec_from_file_location(name,root/path);value=importlib.util.module_from_spec(spec);spec.loader.exec_module(value);return value
        automatic=module("live_automatic","scripts/jasna-auto-detect.py");rule=module("live_query_rule","scripts/jasna-query-refine.py");gpu=module("live_gpu","scripts/jasna-trt-parity.py")
        try:detector=gpu.InstalledTensorRtDetector(Path(profile["executable"]).parent,automatic.mask_components)
        except ImportError as error:raise RuntimeError("自动检测需要安装CUDA PyTorch/OpenCV并匹配官方程序的Python3.13："+str(error)) from error
        try:
            detector.smoke();yield automatic,rule,detector
        finally:detector.close()


def jasna_detect_fresh(image,automatic,rule,detector,query_refine,progress):
    calls=[];whole,queries=detector.detect(image)
    calls.append({"rectangle":[0,0,*image.size],"predictions":whole,"queries":queries,"sources":["whole"]})
    crops=[]
    for index,plan in enumerate(automatic.automatic_windows(image)):
        rect=plan["rectangle"]
        if rect==[0,0,*image.size]:continue
        progress("自动识别窗口 "+str(index+1))
        with image.crop(tuple(rect)) as crop:local,queries=detector.detect(crop)
        translated=[automatic.mark_window_edges(automatic.translate(p,rect),rect,image.size) for p in local]
        crops.extend(translated);calls.append({"rectangle":rect,"predictions":translated,"queries":queries,"sources":plan["sources"]})
    baseline,_=automatic.suppress_clipped_duplicates(automatic.metrics.combined_predictions(whole+crops))
    plans=rule.small_query_windows(calls,image.size,baseline) if query_refine else []
    confirmation=[];additional=[]
    for index,plan in enumerate(plans):
        rect=plan["rectangle"];progress("小查询256确认 "+str(index+1)+"/"+str(len(plans)))
        with image.crop(tuple(rect)) as crop:local,queries=detector.detect(crop)
        translated=[automatic.mark_window_edges(automatic.translate(p,rect),rect,image.size) for p in local]
        confirmation.append({"rectangle":rect,"predictions":translated,"queries":queries});additional.extend(translated)
    rejected=[];final=rule.append_confirmed(baseline,additional,plans,rejected=rejected)
    return {"version":1,"model":"official-rfdetr-v6-fp16","threshold":.25,"queryRefine":query_refine,"usesProvidedRegions":False,
            "baseline":baseline,"predictions":final,"plans":plans,"rejectedConfirmations":rejected,
            "calls":calls,"confirmationCalls":confirmation,"inferenceCalls":len(calls)+len(confirmation),"oldPredictionsPreserved":final[:len(baseline)]==baseline}


def jasna_detection_boxes(report,size):
    width,height=size;boxes=[]
    for prediction in report["predictions"]:
        l,t,r,b=prediction["box"];box=[max(0,int(np.floor(l))),max(0,int(np.floor(t))),min(width,int(np.ceil(r))),min(height,int(np.ceil(b)))]
        if box[2]>box[0] and box[3]>box[1]:boxes.append(box)
    return boxes


def jasna_mask_coverage(predictions,box,size,alpha):
    """Accepted segmentation pixels cover the supplied target; RGB changes never decide detection."""
    import cv2
    width,height=size;l,t,r,b=box;visible=np.asarray(alpha)>0
    target=visible[t:b,l:r];denominator=int(target.sum())
    if not denominator:raise ValueError("蒙版区域没有可见像素")
    union=np.zeros((height,width),bool);contributors=[]
    for prediction in predictions:
        if prediction['score']<=.25 or not prediction['maskNonempty']:continue
        if _box_iou(prediction['box'],box)<=0:continue
        data=prediction.get('maskData')
        if not data:raise ValueError("检测器缺少真实分割数据，不能以框或像素变化代替蒙版命中")
        shape=data['shape'];packed=base64.b64decode(data['bits'],validate=True)
        if len(shape)!=2 or min(shape)<=0 or len(packed)*8<shape[0]*shape[1]:raise ValueError("分割数据尺寸无效")
        small=np.unpackbits(np.frombuffer(packed,np.uint8),bitorder='little',count=shape[0]*shape[1]).reshape(shape).astype(np.float32)
        mask=cv2.resize(small,(width,height),interpolation=cv2.INTER_LINEAR)>.5
        if np.any(mask[t:b,l:r]&target):contributors.append(prediction)
        union|=mask
    return float((union[t:b,l:r]&target).sum()/denominator),contributors


def jasna_detect_mask_guided(image,regions,settings,detector,progress):
    boxes=jasna_region_boxes(image.size,regions)
    if not boxes:raise ValueError("蒙版优先流程需要已有蒙版，请选择含蒙版的数据集或在方案测试中绘制蒙版")
    width,height=image.size;targets=[];calls=[];baseline=[];extra=[]
    expansion=settings['mosaicRetryExpansion'];padding=max(96,expansion)
    for index,box in enumerate(boxes):
        rect=jasna_preprocess_rectangles(image.size,{'mode':'regions','minimumSize':256 if max(box[2]-box[0],box[3]-box[1])<=96 else 512,'padding':padding},[box])[0]
        l,t,r,b=box;local_box=[l-rect[0],t-rect[1],r-rect[0],b-rect[1]]
        target={'index':index,'box':list(box),'rectangle':list(rect),'attempts':[],'matched':False,'resolvedStage':None}
        for stage in ('original','remosaic','expanded'):
            mark=[max(0,l-expansion),max(0,t-expansion),min(width,r+expansion),min(height,b+expansion)] if stage=='expanded' else list(box)
            progress(f'蒙版 {index+1}/{len(boxes)} · '+{'original':'原图检测','remosaic':'蒙版内重新打码检测','expanded':'外扩打码检测'}[stage])
            staged=image if stage=='original' else jasna_remosaic_image(image,[mark],settings['mosaicBlockSize'])
            try:
                crop=jasna_context_crop(staged,rect)
                try:
                    predictions,queries=detector.detect(crop)
                    coverage,contributors=jasna_mask_coverage(predictions,local_box,crop.size,crop.getchannel('A'))
                finally:crop.close()
            finally:
                if staged is not image:staged.close()
            def global_prediction(p):
                out={**p,'box':[p['box'][0]+rect[0],p['box'][1]+rect[1],p['box'][2]+rect[0],p['box'][3]+rect[1]],'window':list(rect),
                     'maskTarget':index,'maskStage':stage}
                if 'components' in p:out['components']=[{**c,'box':[c['box'][0]+rect[0],c['box'][1]+rect[1],c['box'][2]+rect[0],c['box'][3]+rect[1]]} for c in p['components']]
                return out
            accepted=[global_prediction(p) for p in contributors]
            recognized=bool(contributors)
            attempt={'stage':stage,'mosaicBox':None if stage=='original' else mark,'maskCoverage':coverage,'matched':recognized,
                     'maximumBoxIoU':max((_box_iou(p['box'],local_box) for p in contributors),default=0),
                     'predictions':[global_prediction(p) for p in predictions],'queries':queries}
            target['attempts'].append(attempt);calls.append({'rectangle':list(rect),'targetIndex':index,**attempt})
            if recognized:
                target.update(matched=True,resolvedStage=stage,maskCoverage=coverage,mosaicBox=attempt['mosaicBox'],localizationNeedsReview=coverage<.5)
                (baseline if stage=='original' else extra).extend(accepted)
                break
        targets.append(target)
    # Different targets can legitimately share one detected segmentation component.
    def deduplicate(rows):
        result=[]
        for row in sorted(rows,key=lambda p:p['score'],reverse=True):
            if not any(_box_iou(row['box'],old['box'])>.5 for old in result):result.append(row)
        return result
    baseline=deduplicate(baseline);final=baseline+[p for p in deduplicate(extra) if not any(_box_iou(p['box'],old['box'])>.5 for old in baseline)]
    return {'version':2,'model':'official-rfdetr-v6-fp16','threshold':.25,'recognitionCriterion':'accepted-target-segmentation-intersection','localizationCoverageReference':.5,'maskGuided':True,'usesProvidedRegions':True,
            'baseline':baseline,'predictions':final,'targets':targets,'calls':calls,'confirmationCalls':[],
            'inferenceCalls':len(calls),'rawHits':sum(t['resolvedStage']=='original' for t in targets),
            'remosaicHits':sum(t['resolvedStage']=='remosaic' for t in targets),'expandedHits':sum(t['resolvedStage']=='expanded' for t in targets),
            'unresolved':sum(not t['matched'] for t in targets),'localizationReview':sum(t.get('localizationNeedsReview',False) for t in targets),'oldPredictionsPreserved':final[:len(baseline)]==baseline}


def _box_iou(a,b):
    area=max(0,min(a[2],b[2])-max(a[0],b[0]))*max(0,min(a[3],b[3])-max(a[1],b[1]))
    total=max(0,a[2]-a[0])*max(0,a[3]-a[1])+max(0,b[2]-b[0])*max(0,b[3]-b[1])-area
    return area/total if total else 0.


def jasna_text_background_input(original, boxes):
    import cv2
    mask = selected_mask(original, [{"box": box} for box in boxes])
    pixels = np.array(original)
    filled = cv2.inpaint(np.asarray(original.convert("RGB")), mask.astype(np.uint8), 5, cv2.INPAINT_TELEA)
    pixels[mask, :3] = filled[mask]
    return Image.fromarray(pixels)


def jasna_mask_guided_batch(entries, *, on_item=None, on_progress=None):
    settings=jasna_preprocess_settings(entries[0]['profile']);state=jasna_state_directory(entries[0]['profile']);state.mkdir(parents=True,exist_ok=True)
    reports=state/'detections';reports.mkdir(exist_ok=True);results={};pending=[]
    def complete(entry,result):
        results[entry['id']]=result
        if on_item:on_item(entry['id'],result)
    def progress(entry,text):
        emit('status',Path(entry['input']).name+' · '+text,sys.__stdout__)
        if on_progress:on_progress(entry['id'],text,phase='蒙版优先检测')
    if any(e['count']!=1 for e in entries):raise ValueError('蒙版优先流程当前支持1变体')
    active=[]
    for entry in entries:
        if entry['profile'].get('imageRegions'):active.append(entry)
        else:complete(entry,{'error':'蒙版优先流程需要已有蒙版，请选择含蒙版的数据集或在方案测试中绘制蒙版'})
    if not active:return results
    resource_phase('preparing')
    with jasna_detection_engine(entries[0]['profile']) as (_,__,detector):
        resource_phase('processing')
        for entry in active:
            try:
                with Image.open(entry['input']) as source:image=ImageOps.exif_transpose(source).convert('RGBA')
                try:
                    report=jasna_detect_mask_guided(image,entry['profile'].get('imageRegions',[]),settings,detector,lambda text:progress(entry,text))
                    report.update(input=entry['input'],inputSha256=hashlib.sha256(Path(entry['input']).read_bytes()).hexdigest(),size=list(image.size))
                    path=reports/(uuid.uuid4().hex+'.json');path.write_text(json.dumps(report,ensure_ascii=True),encoding='utf-8')
                    boxes=jasna_detection_boxes(report,image.size);matched=sum(t['matched'] for t in report['targets'])
                    summary={'boxes':boxes,'baselineCount':len(report['baseline']),'finalCount':len(report['predictions']),'addedCount':len(report['predictions'])-len(report['baseline']),
                             'queryRefine':False,'maskGuided':True,'targetTotal':len(report['targets']),'matchedTargets':matched,'rawHits':report['rawHits'],
                             'remosaicHits':report['remosaicHits'],'expandedHits':report['expandedHits'],'unresolved':report['unresolved'],'localizationReview':report.get('localizationReview',0),'reportPath':str(path)}
                    log=f"蒙版目标 {matched}/{len(report['targets'])}：原图 {report['rawHits']}，重打码 {report['remosaicHits']}，外扩 {report['expandedHits']}；未识别 {report['unresolved']}，定位待复核 {report.get('localizationReview',0)}"
                    target=Path(entry['output']);target.parent.mkdir(parents=True,exist_ok=True)
                    if settings['detectionOnly']:
                        rgb=image.convert('RGB');draw=ImageDraw.Draw(rgb)
                        for item in report['targets']:draw.rectangle(tuple(item['box']),outline=(30,165,90) if item['matched'] else (210,45,40),width=2)
                        preview=rgb.convert('RGBA');preview.putalpha(image.getchannel('A'));preview.save(target,'PNG');preview.close();rgb.close()
                        complete(entry,{'path':str(target),'paths':[str(target)],'detectionOnly':True,'detected':boxes,'detection':summary,'log':log+'；仅检测蒙版状态，临时打码不是原图检出率'})
                    else:
                        image.save(target,'PNG');pending.append({'entry':entry,'report':report,'detection':summary,'log':log})
                finally:image.close()
            except Exception as error:complete(entry,{'error':'蒙版优先处理失败：'+str(error)})
    if pending:
        with tempfile.TemporaryDirectory(prefix='mask-repair-',dir=state) as directory:
            jobs=[];owners={}
            for image_index,item in enumerate(pending):
                entry=item['entry']
                targets = [target for target in item['report']['targets'] if target['matched']]
                source = entry['input']
                text_background = entry['profile'].get('textBackground') is True
                if text_background and targets:
                    try:
                        source = str(Path(directory) / f"text-background-{image_index}.png")
                        with Image.open(entry['input']) as original, original.convert("RGBA") as rgba:
                            # Give the restorer background context without letting it copy the original strokes back.
                            with jasna_text_background_input(rgba, [target['box'] for target in targets]) as cleared:
                                cleared.save(source, "PNG")
                    except Exception as error:
                        item.setdefault('errors', []).append("无法准备文字背景：" + str(error));continue
                for target in targets:
                    identifier=f"{image_index}-{target['index']}";owners[identifier]=(item,target)
                    p={**entry['profile'],'detectionMode':'off','imageRegions':[target['box']],
                       'preprocess':{'mode':'regions' if target['resolvedStage']=='original' and not text_background else 'remosaic','context':'regions','padding':96,'minimumSize':256,'feather':32,
                                     'mosaicBlockSize':settings['mosaicBlockSize'],'mosaicRetryExpansion':0},
                       'cli':{**entry['profile'].get('cli',{}),'--detection-model':'rfdetr-v6','--detection-score-threshold':'.25'}}
                    jobs.append({'id':identifier,'input':source,'output':str(Path(directory)/(identifier+'.png')),'count':1,'profile':p,
                                 'cropPlan':[{'rectangle':target['rectangle'],'regionIndex':0,'box':target['box']}],
                                 'mosaicRegions':[target['mosaicBox']] if target['mosaicBox'] else [target['box']]})
            def repaired(identifier,outcome):
                item,target=owners[identifier];entry=item['entry']
                if outcome.get('error'):item.setdefault('errors',[]).append(outcome['error']);return
                merged=jasna_merge_retry(entry['input'],entry['output'],outcome['paths'][0],[t['box'] for t in item['report']['targets']],[target['index']],32)
                destination=Path(entry['output']);temporary=destination.with_suffix('.mask.tmp')
                try:merged.save(temporary,'PNG');temporary.replace(destination)
                finally:merged.close();temporary.unlink(missing_ok=True)
            def repair_progress(identifier,detail,**values):
                item,_=owners[identifier]
                on_progress(item['entry']['id'],detail,**values)
            if jobs:jasna_preprocess_batch_once(jobs,on_item=repaired,on_progress=repair_progress if on_progress else None)
            for item in pending:
                entry=item['entry'];out={'path':entry['output'],'paths':[entry['output']],'detection':item['detection'],'detected':item['detection']['boxes'],'log':item['log']+'；修复候选需复核'}
                if item.get('errors'):out['error']='局部修复失败，保留已完成结果：'+'；'.join(item['errors'])
                complete(entry,out)
    return results


def jasna_automatic_batch(entries, *, on_item=None, on_progress=None):
    outcomes={};settings=jasna_preprocess_settings(entries[0]["profile"]);bases={};pending=[]
    if settings.get('maskGuided'):return jasna_mask_guided_batch(entries,on_item=on_item,on_progress=on_progress)
    if any(entry["count"]!=1 for entry in entries):raise ValueError("自动检测补检当前支持1变体")
    def complete(entry,result):
        outcomes[entry["id"]]=result
        if on_item:on_item(entry["id"],result)
    def progress(entry,text):
        emit("status",Path(entry["input"]).name+" · "+text,sys.__stdout__)
        if on_progress:on_progress(entry["id"],text,phase="自动检测补检")
    if not settings["detectionOnly"]:
        native=[{**entry,"profile":{**entry["profile"],"detectionMode":"off","preprocess":{"mode":"none"}}} for entry in entries]
        bases=jasna_preprocess_batch_once(native,on_progress=on_progress)
    state=jasna_state_directory(entries[0]["profile"]);reports=state/"detections";reports.mkdir(parents=True,exist_ok=True)
    resource_phase("preparing")
    emit("status","正在加载官方v6 FP16检测器",sys.__stdout__)
    engine_context=jasna_detection_engine(entries[0]["profile"])
    try:engine_bundle=engine_context.__enter__()
    except Exception as error:
        for entry in entries:complete(entry,{**bases.get(entry["id"],{}),"error":"自动检测初始化失败，保留首轮结果："+str(error)})
        return outcomes
    try:
        automatic,rule,detector=engine_bundle
        resource_phase("processing")
        for entry in entries:
            image=None
            try:
                if bases.get(entry["id"],{}).get("error"):complete(entry,bases[entry["id"]]);continue
                with Image.open(entry["input"]) as original:image=ImageOps.exif_transpose(original).convert("RGBA")
                progress(entry,"扫描原图，不使用已有蒙版")
                report=jasna_detect_fresh(image,automatic,rule,detector,settings["queryRefine"],lambda text:progress(entry,text))
                report.update(input=entry["input"],size=list(image.size),inputSha256=hashlib.sha256(Path(entry["input"]).read_bytes()).hexdigest())
                report_path=reports/(uuid.uuid4().hex+".json");report_path.write_text(json.dumps(report,ensure_ascii=True),encoding="utf-8")
                boxes=jasna_detection_boxes(report,image.size)
                summary={"boxes":boxes,"baselineCount":len(report["baseline"]),"finalCount":len(report["predictions"]),
                         "addedCount":len(report["predictions"])-len(report["baseline"]),"queryRefine":settings["queryRefine"],"reportPath":str(report_path)}
                log=f'自动检测：{summary["finalCount"]} 框，小查询新增 {summary["addedCount"]} 框；v6 FP16 / 0.25'
                if settings["detectionOnly"]:
                    rgb=image.convert("RGB");draw=ImageDraw.Draw(rgb)
                    for index,prediction in enumerate(report["predictions"]):
                        l,t,r,b=prediction["box"];draw.rectangle((l,t,r,b),outline=(230,135,35) if index>=len(report["baseline"]) else (30,165,90),width=2)
                    preview=rgb.convert("RGBA");preview.putalpha(image.getchannel("A"));target=Path(entry["output"]);target.parent.mkdir(parents=True,exist_ok=True);preview.save(target,"PNG");preview.close();rgb.close()
                    complete(entry,{"path":str(target),"paths":[str(target)],"log":log+"；仅检测标框预览，不是去码结果", "detectionOnly":True,"detected":boxes,"detection":summary})
                else:
                    base=bases[entry["id"]];before_path=base["paths"][0]
                    with Image.open(before_path) as before:delta=np.abs(np.asarray(before.convert("RGB")).astype(np.int16)-np.asarray(image.convert("RGB")).astype(np.int16))
                    weak=[index for index,(l,t,r,b) in enumerate(boxes) if float(np.any(delta[t:b,l:r]>8,axis=2).mean())<=.01]
                    if not weak:complete(entry,{**base,"log":base.get("log","")+"\n"+log,"detection":summary,"detected":boxes})
                    else:pending.append({"entry":entry,"base":base,"boxes":boxes,"indices":weak,"detection":summary,"log":log})
            except Exception as error:complete(entry,{**bases.get(entry["id"],{}),"error":"自动检测补检失败："+str(error)})
            finally:
                if image is not None:image.close()
    finally:engine_context.__exit__(*sys.exc_info())
    if pending:
        with tempfile.TemporaryDirectory(prefix="automatic-repair-",dir=state) as directory:
            retries=[];by_id={item["entry"]["id"]:item for item in pending}
            for index,item in enumerate(pending):
                entry=item["entry"]
                retries.append({**entry,"output":str(Path(directory)/(str(index)+".png")),"profile":{**entry["profile"],"detectionMode":"off",
                    "imageRegions":[item["boxes"][i] for i in item["indices"]],"preprocess":{"mode":"regions","padding":96,"minimumSize":256,"feather":32}}})
            def repaired(identifier,result):
                item=by_id[identifier];entry=item["entry"];base=item["base"]
                final={**base,"detection":item["detection"],"detected":item["boxes"],"log":base.get("log","")+"\n"+item["log"]+"\n"+result.get("log","")}
                try:
                    if result.get("error"):raise RuntimeError(result["error"])
                    merged=jasna_merge_retry(entry["input"],base["paths"][0],result["paths"][0],item["boxes"],item["indices"],32)
                    target=Path(base["paths"][0]);temporary=target.with_suffix(".automatic.tmp")
                    try:merged.save(temporary,"PNG");temporary.replace(target)
                    finally:merged.close();temporary.unlink(missing_ok=True)
                except Exception as error:final["error"]="自动补修失败，保留首轮结果："+str(error)
                complete(entry,final)
            jasna_preprocess_batch_once(retries,on_item=repaired,on_progress=on_progress)
    return outcomes


def jasna_preprocess_batch(entries, *, on_item=None, on_progress=None):
    if jasna_preprocess_settings(entries[0]["profile"])["mode"]=="automatic":return jasna_automatic_batch(entries,on_item=on_item,on_progress=on_progress)
    if any(jasna_preprocess_settings(entry["profile"]).get("remosaicFallback") for entry in entries):
        return jasna_remosaic_batch(entries,original_first=True,on_item=on_item,on_progress=on_progress)
    if any(jasna_preprocess_settings(entry["profile"]).get("gridRetry") for entry in entries):
        return jasna_grid_retry_batch(entries,on_item=on_item,on_progress=on_progress)
    if jasna_preprocess_settings(entries[0]["profile"])["mode"]=="remosaic":
        return jasna_remosaic_batch(entries,on_item=on_item,on_progress=on_progress)
    if any(jasna_preprocess_settings(entry["profile"]).get("smallRegionRetry") for entry in entries):
        return jasna_small_region_batch(entries,on_item=on_item,on_progress=on_progress)
    return jasna_preprocess_batch_once(entries,on_item=on_item,on_progress=on_progress)


def jasna_preprocess_batch_once(entries, *, on_item=None, on_progress=None):
    if jasna_preprocess_settings(entries[0]["profile"])["mode"]=="hybrid":return jasna_hybrid_batch(entries,on_item=on_item,on_progress=on_progress)
    outcomes={};prepared=[]
    def complete(entry,result):
        outcomes[entry["id"]]=result
        if on_item: on_item(entry["id"],result)
    first=entries[0]["profile"]
    state=jasna_state_directory(first);state.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="preprocess-",dir=state) as directory:
        root=Path(directory);inputs=root/"input";outputs=root/"output";inputs.mkdir();outputs.mkdir()
        for entry_index,entry in enumerate(entries):
            started = time.monotonic()
            original=None
            try:
                settings=jasna_preprocess_settings(entry["profile"])
                stat=Path(entry["input"]).stat()
                with Image.open(entry["input"]) as image: original=ImageOps.exif_transpose(image).convert("RGBA")
                crop_plan=entry.get("cropPlan")
                if crop_plan is None:crop_plan=jasna_context_plan(original,settings,entry["profile"].get("imageRegions",[]))
                rects=[tuple(crop["rectangle"]) for crop in crop_plan]
                if settings["mode"]=="remosaic":
                    marked=jasna_remosaic_image(original,entry.get("mosaicRegions",entry["profile"].get("imageRegions",[])),settings["mosaicBlockSize"])
                    original.close();original=marked
                if on_progress:on_progress(entry["id"],"正在准备图片",phase="准备裁块")
                emit("status",Path(entry["input"]).name+" · 预处理 "+str(len(rects))+" 个裁块",sys.__stdout__)
                names=[]
                for index,rect in enumerate(rects):
                    name=f"image-{entry_index:06d}-part-{index:06d}"
                    crop=jasna_context_crop(original,rect)
                    try:crop.save(inputs/(name+".png"),"PNG")
                    finally:crop.close()
                    names.append(name)
                prepared.append({**entry,"settings":settings,"rectangles":rects,"cropPlan":crop_plan,"names":names,"sourceStat":(stat.st_size,stat.st_mtime_ns)})
            except Exception as error:complete(entry,{"error":str(error)})
            finally:
                if original is not None:original.close()
                resource_timing("cropPreparation", started, time.monotonic())
        if not prepared:return outcomes
        args=jasna_arguments(first,image=True)
        for flag in ("--working-directory","--output-pattern"):
            if flag in args:
                index=args.index(flag);del args[index:index+2]
        command=[first["executable"],"--input",str(inputs),"--output",str(outputs),*args,"--output-pattern","{original}.png"]
        if "--log-level" not in command:command+=["--log-level","info"]
        verified=set();log_lines=[];active=None
        by_name={name+".png":(entry,index+1) for entry in prepared for index,name in enumerate(entry["names"])}
        def remember_log(line):
            nonlocal active
            match=re.match(r"\[\d+/\d+\] Processing (.+?) -> ",line)
            if match:active=by_name.get(match.group(1))
            if active and on_progress and line.strip():
                entry,part=active
                on_progress(entry["id"],line,phase="处理图片",part=part,parts=len(entry["names"]))
            log_lines.append(line)
            if len(log_lines)>1200:del log_lines[:600]
        def paths_for(entry,variant):
            return [jasna_variant_paths(outputs/(name+".png"),entry["count"])[variant] for name in entry["names"]]
        def ready(entry):
            for variant in range(entry["count"]):
                for path in paths_for(entry,variant):
                    if path in verified:continue
                    try:
                        with Image.open(path) as image:image.verify()
                    except (OSError,SyntaxError,ValueError):return False
                    verified.add(path)
            return True
        def finish(entry,logs,error=None):
            started = time.monotonic()
            original=None
            try:
                if error:raise RuntimeError(error)
                stat=Path(entry["input"]).stat()
                if (stat.st_size,stat.st_mtime_ns)!=entry["sourceStat"]:raise ValueError("原图在处理期间发生变化，请重新运行")
                with Image.open(entry["input"]) as image: original=ImageOps.exif_transpose(image).convert("RGBA")
                targets=jasna_variant_paths(Path(entry["output"]),entry["count"])
                for variant,target in enumerate(targets):
                    paths=paths_for(entry,variant)
                    if not all(path.is_file() for path in paths):raise RuntimeError("Jasna 未生成全部裁块结果")
                    regions=[crop["box"] for crop in entry["cropPlan"]] if entry["cropPlan"] and entry["cropPlan"][0]["box"] is not None else None
                    if entry["settings"]["mode"]=="remosaic":
                        cleaned=[]
                        for index,(rect,path) in enumerate(zip(entry["rectangles"],paths)):
                            context=jasna_context_crop(original,rect)
                            try:restored=jasna_remove_temporary_mosaic(context,inputs/(entry["names"][index]+".png"),path)
                            finally:context.close()
                            temporary_crop=root/("clean-"+entry["names"][index]+"-"+str(variant)+".png")
                            try:restored.save(temporary_crop,"PNG")
                            finally:restored.close()
                            cleaned.append(temporary_crop)
                        paths=cleaned
                    blended=jasna_blend_preprocessed(original,entry["rectangles"],paths,entry["settings"].get("feather",0),regions,
                                                     entry["profile"].get("imageRegions",[]) if regions is not None else None)
                    target.parent.mkdir(parents=True,exist_ok=True);temporary=target.with_name("."+target.name+"."+uuid.uuid4().hex+".tmp")
                    try:blended.save(temporary,"PNG");temporary.replace(target)
                    finally:temporary.unlink(missing_ok=True)
                result={"path":str(targets[0]),"paths":[str(path) for path in targets],"log":logs,"contextCrops":entry["cropPlan"]}
            except Exception as failure:result={"error":str(failure),"log":logs}
            finally:
                if original is not None:original.close()
                if not error:
                    resource_timing("pasteback", started, time.monotonic())
            complete(entry,result)
        def publish_ready():
            for entry in prepared:
                if entry["id"] not in outcomes and ready(entry):finish(entry,"\n".join(tuple(log_lines))[-65536:])
        for entry in prepared:
            if not entry["names"]:finish(entry,"网格没有与蒙版相交的候选，保留原内容")
        if len(outcomes)==len(entries):return outcomes
        code,logs=run_jasna_command(command,Path(first["executable"]).parent,
            environment={**os.environ,"PYTHONUNBUFFERED":"1"},on_line=remember_log,on_tick=publish_ready if on_item else None)
        for result in outcomes.values():result["log"]=logs
        for entry in prepared:
            if entry["id"] not in outcomes:finish(entry,logs,"Jasna 分块修复失败。"+logs[-6000:] if code else None)
    return outcomes


def jasna_render_image(profile, source, output, count):
    result=jasna_preprocess_batch([{"id":"preview","input":str(source),"output":str(output),"count":count,"profile":profile}])["preview"]
    if result.get("error"):raise RuntimeError(result["error"])
    return 0,result["log"]


def jasna_preview_parameters(profile):
    values=jasna_values(profile);defaults={field["flag"]:field.get("default") for field in JASNA_SCHEMA}
    def value(flag): return values.get(flag,defaults.get(flag))
    detector=str(value("--detection-model"))
    threshold=value("--detection-score-threshold")
    if threshold is None: threshold=.25 if "yolo" in detector else .4 if detector in ("rfdetr-v6-large","rfdetr-vr-v1") else .35
    return {"steps":int(float(value("--sd15-steps"))),"strength":float(value("--sd15-strength")),"seed":int(float(value("--sd15-seed"))),
            "model":value("--image-restoration-model-name"),"freeu":value("--sd15-freeu"),"detector":detector,
            "detectorPath":value("--detection-model-path"),"threshold":float(threshold),"fp16":value("--fp16"),
            **({"preprocess":jasna_preprocess_identity(profile)} if jasna_preprocess_identity(profile) else {})}


def jasna_write_preview_index(plan):
    path=plan["identity"];temporary=path.with_suffix("."+uuid.uuid4().hex+".tmp")
    try: temporary.write_text(json.dumps({"cacheKey":plan["key"]}),encoding="utf-8");temporary.replace(path)
    finally: temporary.unlink(missing_ok=True)


def jasna_preview_plan(profile):
    source = Path(profile.get("input",""))
    if not source.is_file() or source.suffix.lower() not in IMAGE_SUFFIXES: raise ValueError("请选择图片")
    root = jasna_state_directory(profile) / "image-previews"
    cli = {**profile.get("cli",{}),"--sd15-variants":"1"}
    args = jasna_arguments({**profile,"cli":cli},image=True)
    executable = Path(profile["executable"])
    source_stat,program_stat=source.stat(),executable.stat()
    context={"source":str(source.resolve()),"mtime":source_stat.st_mtime_ns,"size":source_stat.st_size,
             "program":str(executable),"programMtime":program_stat.st_mtime_ns,"programSize":program_stat.st_size}
    key = hashlib.sha256(json.dumps({**context,"args":args},sort_keys=True).encode()).hexdigest()
    preprocessing=jasna_preprocess_identity(profile)
    if preprocessing: key=hashlib.sha256(json.dumps({**context,"args":args,"preprocess":preprocessing},sort_keys=True).encode()).hexdigest()
    identity=root/("identity-"+hashlib.sha256(json.dumps({**context,"parameters":jasna_preview_parameters(profile)},sort_keys=True).encode()).hexdigest()+".json")
    indexed=None
    if identity.is_file():
        indexed=json.loads(identity.read_text(encoding="utf-8")).get("cacheKey")
        if not isinstance(indexed,str) or len(indexed)!=64 or any(char not in "0123456789abcdef" for char in indexed): raise ValueError("图片候选缓存索引无效")
        if (root/(indexed+".png")).is_file(): key=indexed
    output = root / (key + ".png")
    plan={"source":source,"root":root,"args":args,"executable":executable,"key":key,"output":output,"identity":identity}
    if output.is_file() and indexed!=key: jasna_write_preview_index(plan)
    return plan


def jasna_preview(profile):
    plan=jasna_preview_plan(profile)
    source,root,args,executable,key,output=(plan[name] for name in ("source","root","args","executable","key","output"))
    if jasna_preprocess_settings(profile)["mode"]=="automatic":
        root.mkdir(parents=True,exist_ok=True)
        result=jasna_automatic_batch([{"id":"preview","input":str(source),"output":str(output),"count":1,"profile":profile}])["preview"]
        if result.get("error"):raise RuntimeError(result["error"])
        jasna_write_preview_index(plan)
        return {**result,"cacheKey":key}
    if output.is_file():
        jasna_preserve_image_alpha(source,[output])
        return {"path":str(output),"paths":[str(output)],"cacheKey":key,"log":"使用已有候选",**jasna_output_report(profile,[output])}
    root.mkdir(parents=True,exist_ok=True)
    partial = root / (key + ".partial.png")
    command=[str(executable),"--input",str(source),"--output",str(partial),*args]
    if "--log-level" not in command: command += ["--log-level","info"]
    code,logs = jasna_render_image(profile,source,partial,1) if jasna_preprocess_settings(profile)["mode"]!="none" else run_jasna_command(command,executable.parent)
    if code or not partial.is_file(): raise RuntimeError("官方图片候选生成失败。"+logs[-6000:])
    with Image.open(partial) as image: image.verify()
    jasna_preserve_image_alpha(source,[partial])
    partial.replace(output)
    jasna_write_preview_index(plan)
    return {"path":str(output),"paths":[str(output)],"cacheKey":key,"log":logs,**jasna_output_report(profile,[output])}


def jasna_preview_batch(profile):
    if jasna_preprocess_settings(profile)["mode"]=="automatic":
        if int(jasna_values(profile).get("--sd15-variants",1))!=1:raise ValueError("自动检测补检当前支持1变体")
        result=jasna_preview(profile)
        return {**result,"candidates":[{"seed":profile.get("seed",0),"path":result["path"],"cacheKey":result["cacheKey"]}],"generated":1}
    values=jasna_values(profile)
    try:
        raw_count=float(values.get("--sd15-variants",1)); raw_seed=float(values["--sd15-seed"])
        if not np.isfinite(raw_count) or not np.isfinite(raw_seed) or not raw_count.is_integer() or not raw_seed.is_integer(): raise ValueError()
        count,seed=int(raw_count),int(raw_seed)
    except (ValueError,TypeError): raise ValueError("变体数量和种子必须是整数") from None
    if not 1 <= count <= 8: raise ValueError("变体数量范围为 1–8")
    if not 0 <= seed <= 4294967295 or seed+count-1 > 4294967295:
        raise ValueError("种子与变体数量组合超出范围，最后一个种子不能超过 4294967295")
    plans=[]
    for offset in range(count):
        number=seed+offset
        planned=jasna_preview_plan({**profile,"seed":number,"cli":{**profile.get("cli",{}),"--sd15-seed":str(number)}})
        plans.append(planned)
    missing=[index for index,plan in enumerate(plans) if not plan["output"].is_file()]
    groups=[]
    for index in missing:
        if groups and index == groups[-1][-1]+1: groups[-1].append(index)
        else: groups.append([index])
    logs=[]
    for group in groups:
        first=group[0];plan=plans[first]
        plan["root"].mkdir(parents=True,exist_ok=True)
        partial=plan["root"]/(".batch-"+uuid.uuid4().hex+".partial.png")
        group_profile={**profile,"seed":seed+first,"cli":{**profile.get("cli",{}),"--sd15-seed":str(seed+first),"--sd15-variants":str(len(group))}}
        args=jasna_arguments(group_profile,image=True)
        command=[str(plan["executable"]),"--input",str(plan["source"]),"--output",str(partial),*args]
        if "--log-level" not in command: command += ["--log-level","info"]
        expected=jasna_variant_paths(partial,len(group))
        try:
            code,log=jasna_render_image(group_profile,plan["source"],partial,len(group)) if jasna_preprocess_settings(profile)["mode"]!="none" else run_jasna_command(command,plan["executable"].parent)
            logs.append(log)
            if code or not all(path.is_file() for path in expected): raise RuntimeError("官方图片候选生成失败。"+log[-6000:])
            for path in expected:
                with Image.open(path) as image: image.verify()
            for index,path in zip(group,expected):
                path.replace(plans[index]["output"]);jasna_write_preview_index(plans[index])
        finally:
            for path in [partial,*expected]: path.unlink(missing_ok=True)
    candidates=[{"seed":seed+index,"path":str(plan["output"]),"cacheKey":plan["key"]} for index,plan in enumerate(plans)]
    jasna_preserve_image_alpha(plans[0]["source"],[item["path"] for item in candidates])
    return {"path":candidates[0]["path"],"paths":[item["path"] for item in candidates],"candidates":candidates,"generated":len(missing),
            "log":"\n".join(logs)[-65536:] if logs else "使用已有候选",**jasna_output_report(profile,[item["path"] for item in candidates])}


def jasna_preview_path(profile):
    key = str(profile.get("cacheKey",""))
    if len(key)!=64 or any(char not in "0123456789abcdef" for char in key): raise ValueError("候选编号无效")
    return jasna_state_directory(profile)/"image-previews"/(key+".png")


def jasna_delete_preview(profile):
    cached = jasna_preview_path(profile)
    cached.unlink(missing_ok=True)
    return {"path":str(cached),"paths":[],"log":"已删除候选"}


def jasna_save_preview(profile):
    cached = jasna_preview_path(profile)
    if not cached.is_file(): raise ValueError("候选文件不存在，请重新生成")
    source = Path(profile["input"])
    output, skipped = jasna_resolve_conflict(jasna_output_path(profile,source,True),source,1,profile.get("fileConflict","auto_rename"))
    if not skipped:
        output.parent.mkdir(parents=True,exist_ok=True)
        temporary = output.with_name("." + output.name + ".jasna-save-" + uuid.uuid4().hex + ".tmp")
        try:
            shutil.copy2(cached,temporary);temporary.replace(output)
        finally:
            if temporary.exists(): temporary.unlink()
    return {"path":str(output),"paths":[str(output)],"skipped":skipped,"log":"已跳过已有文件" if skipped else "已保存所选候选"}


def jasna_video_command(profile, source, output, logs):
    command = str(profile.get("cli",{}).get("--post-export-video-command") or "").strip()
    if not command: return logs
    log_path = output.with_name(output.name + ".log")
    if "{log}" in command: log_path.write_text(logs,encoding="utf-8")
    values = {"input":str(source.resolve()),"output":str(output.resolve()),"output_dir":str(output.parent.resolve()),
              "output_stem":output.stem,"output_suffix":output.suffix,"log":str(log_path.resolve())}
    def quote(value):
        if os.name != "nt": return shlex.quote(value)
        trailing = len(value)-len(value.rstrip("\\"))
        return '"' + value + "\\" * trailing + '"'
    expanded = re.sub(r"\{(input|output|output_dir|output_stem|output_suffix|log)\}",lambda match:quote(values[match.group(1)]),command)
    invocation = ["cmd.exe","/d","/s","/c",expanded] if os.name=="nt" else ["/bin/sh","-c",expanded]
    code,command_logs = run_jasna_command(invocation,output.parent)
    if code: raise RuntimeError("每个视频完成后的命令执行失败。"+command_logs[-3000:])
    return (logs + "\n" + command_logs)[-65536:]


def jasna_publish_batch(plan):
    batch = plan["batch"]
    sources = jasna_variant_paths(Path(batch["output"]), plan["variants"])
    if not all(path.is_file() for path in sources):
        raise RuntimeError("官方 Jasna 未生成全部结果，请检查其检测、授权和模型日志")
    if plan["image"]:jasna_preserve_image_alpha(batch["input"],sources)
    targets = jasna_variant_paths(Path(plan["path"]), plan["variants"])
    for source, target in zip(sources, targets):
        target.parent.mkdir(parents=True, exist_ok=True)
        temporary = target.with_name("." + target.name + ".jasna-batch-" + uuid.uuid4().hex + ".tmp")
        try:
            shutil.move(str(source), str(temporary)); temporary.replace(target)
        finally: temporary.unlink(missing_ok=True)
    return targets


def jasna_release_batch_input(plan):
    batch = plan.get("batch")
    if not batch: return
    Path(batch["input"]).unlink(missing_ok=True)
    root = Path(batch["root"])
    if not any((root / "input").iterdir()): shutil.rmtree(root)


def jasna_batch(profile, *, report_items=True, on_item=None):
    """Use the official folder CLI for compatible queue items, retaining per-item records."""
    entries, results, reserved = [], {}, set()
    def event(entry, **data):
        if on_item:
            on_item({"id":entry["id"], **data}); return
        if not report_items:
            if data.get("running"): emit("status", "正在处理 · " + Path(entry["profile"]["input"]).name, sys.__stdout__)
            return
        emit("status", "JASNA_ITEM " + json.dumps({"id":entry["id"], **data}, ensure_ascii=True), sys.__stdout__)
    for job in profile.get("jobs", []):
        entry = {"id":job["id"], "profile":{**profile, **job, "operation":"process", "jobId":job["id"]}}
        try:
            plan = jasna_plan(entry["profile"])
            entry["plan"] = plan
            if plan.get("skipped"):
                result = {"path":"", "paths":[], "log":"按文件冲突或进度策略跳过", "skipped":True}
                results[entry["id"]] = result; event(entry, result=result); continue
            if "manifest" not in plan: raise ValueError("旧进度与当前任务不一致，请先选择处理方式")
            output = Path(plan["path"])
            expected = lambda path: jasna_variant_paths(path, plan["variants"])
            policy = profile.get("fileConflict", "auto_rename")
            if not plan["resume"] and any(str(path).casefold() in reserved for path in expected(output)):
                if policy == "skip":
                    result = {"path":"", "paths":[], "log":"按文件冲突策略跳过", "skipped":True}
                    results[entry["id"]] = result; event(entry, result=result); continue
                if policy == "auto_rename":
                    index = 1
                    while any(path.exists() or str(path).casefold() in reserved for path in expected(output.with_stem(output.stem + f"_{index}"))): index += 1
                    plan["path"] = str(output.with_stem(output.stem + f"_{index}"))
            reserved.update(str(path).casefold() for path in expected(Path(plan["path"])))
            entries.append(entry)
        except Exception as error:
            result = {"error":str(error)}
            results[entry["id"]] = result; event(entry, result=result)

    def single(entry):
        event(entry, running=True)
        try:
            # Keep the reserved destination when previous batch items share a filename.
            result = process_jasna({**entry["profile"], "_queuePlan":entry["plan"]})
        except Exception as error: result = {"error":str(error)}
        results[entry["id"]] = result; event(entry, result=result)

    groups = {}
    for entry in entries:
        plan = entry["plan"]
        if (plan["resume"] and not plan.get("batch")) or entry["profile"].get("cli", {}).get("--segments"):
            single(entry); continue
        args = list(plan["arguments"])
        for flag in ("--output-pattern", "--working-directory"):
            if flag in args:
                index = args.index(flag); del args[index:index+2]
        key = (plan["image"], Path(plan["path"]).suffix.lower(), tuple(args), plan.get("batch", {}).get("root"))
        groups.setdefault(key, []).append(entry)
    for (image, suffix, args, saved_root), group in groups.items():
        if image and any(jasna_preprocess_settings(entry["profile"])["mode"]!="none" for entry in group):
            for entry in group:jasna_write_manifest(entry["plan"],"running")
            by_id={entry["id"]:entry for entry in group}
            def completed(identifier,result):
                entry=by_id[identifier]
                if not result.get("error") and not result.get("detectionOnly"):
                    try:
                        report=jasna_output_report(entry["profile"],result["paths"])
                        if result.get("repair") and report.get("repair"):report["repair"]={**result["repair"],**report["repair"]}
                        result.update(report)
                    except Exception as error:result["error"]="逐框结果检查失败："+str(error)
                jasna_write_manifest(entry["plan"],"failed" if result.get("error") else "done")
                results[identifier]=result;event(entry,result=result)
            progress_started=set()
            def item_progress(identifier,detail,**values):
                if identifier not in progress_started:
                    progress_started.add(identifier);event(by_id[identifier],running=True)
                event(by_id[identifier],progress={"detail":detail,**values})
            jasna_preprocess_batch([{"id":entry["id"],"input":entry["profile"]["input"],"output":entry["plan"]["path"],"count":entry["plan"]["variants"],"profile":entry["profile"]} for entry in group],on_item=completed,on_progress=item_progress)
            continue
        if len(group) == 1:
            single(group[0]); continue
        root = Path(saved_root) if saved_root else jasna_state_directory(profile) / "batches" / uuid.uuid4().hex
        inputs, outputs = root / "input", root / "output"
        if saved_root and {path.name for path in inputs.iterdir()} != {Path(entry["plan"]["batch"]["input"]).name for entry in group}:
            for entry in group: single(entry)
            continue
        requested_work = profile.get("cli", {}).get("--working-directory")
        work = Path(group[0]["plan"]["work"]) if saved_root else Path(requested_work) / "jasna-batches" / root.name if requested_work else root / "work"
        if not saved_root:
            inputs.mkdir(parents=True); outputs.mkdir()
        for index, entry in enumerate(group):
            if saved_root:
                jasna_write_manifest(entry["plan"], "running")
                continue
            source = Path(entry["profile"]["input"])
            staged = inputs / (f"{index:08d}" + (".png" if image else source.suffix.lower()))
            try:
                if image and source.suffix.lower() != ".png":
                    with Image.open(source) as original:
                        pixels = original if original.mode in ("RGB","RGBA","L","LA","P","I","I;16") else original.convert("RGB")
                        pixels.save(staged, "PNG", **{key:original.info[key] for key in ("exif","icc_profile") if key in original.info})
                else:
                    try: os.link(source, staged)
                    except OSError:
                        emit("status", "输入文件不能硬链接，正在准备批次副本：" + source.name, sys.__stdout__)
                        shutil.copy2(source, staged)
                plan = entry["plan"]
                plan["work"] = str(work)
                plan["batch"] = {"root":str(root), "input":str(staged), "output":str(outputs / (staged.stem + suffix))}
                jasna_write_manifest(plan, "running")
            except Exception as error:
                staged.unlink(missing_ok=True)
                result = {"error":"准备批次输入失败：" + str(error)}
                results[entry["id"]] = result; event(entry, result=result)
        pending = [entry for entry in group if entry["id"] not in results]
        if not pending:
            shutil.rmtree(root); continue
        by_name = {Path(entry["plan"]["batch"]["input"]).name:entry for entry in pending}
        active, item_log = None, []
        def finish(entry, error=None):
            if entry["id"] in results: return
            plan = entry["plan"]
            logs = "\n".join(item_log)[-65536:]
            try:
                if error: raise RuntimeError(error)
                final_outputs = jasna_publish_batch(plan)
                if not image:
                    logs = jasna_video_command(entry["profile"], Path(entry["profile"]["input"]), final_outputs[0], logs)
                report=jasna_output_report(entry["profile"],final_outputs) if image else {}
                jasna_write_manifest(plan, "done")
                jasna_release_batch_input(plan)
                result = {"path":str(final_outputs[0]), "paths":[str(path) for path in final_outputs],
                          "log":logs, **report}
            except Exception as failure:
                jasna_write_manifest(plan, "failed")
                result = {"error":str(failure), "log":logs}
            results[entry["id"]] = result; event(entry, result=result)
        def line_received(line):
            nonlocal active, item_log
            match = re.match(r"\[\d+/\d+\] Processing (.+?) -> ", line)
            if match and match.group(1) in by_name:
                if active is not None: finish(active)
                active = by_name[match.group(1)]; item_log = []
                event(active, running=True)
            if active is not None and line.strip():event(active,progress={"detail":line,"phase":"整图处理"})
            item_log.append(line)
            if len(item_log) > 1200: del item_log[:600]
        executable = Path(profile["executable"])
        command = [str(executable), "--input",str(inputs), "--output",str(outputs), *args,
                   "--output-pattern","{original}" + suffix]
        if not image: command += ["--working-directory",str(work)]
        if "--log-level" not in command: command += ["--log-level","info"]
        decoder = profile.get("decoder", "auto")
        if decoder not in ("auto","vali","pyav-hw","pyav-sw"): raise ValueError("无效的视频解码器")
        try:
            code, logs = run_jasna_command(command, executable.parent,
                environment={**os.environ, "JASNA_DECODE_BACKEND":decoder, "PYTHONUNBUFFERED":"1"}, on_line=line_received)
            if active is not None: finish(active, ("官方 Jasna 执行失败。" + logs[-6000:]) if code else None)
            for entry in pending:
                if entry["id"] in results: continue
                if code and active is None:
                    finish(entry, "官方 Jasna 启动失败。" + logs[-6000:])
                elif code:
                    # A bad image can stop the official folder loop; continue untouched queue items.
                    single(entry)
                else: finish(entry)
        finally:
            if image or all(results.get(entry["id"], {}).get("error") is None for entry in pending):
                if root.exists(): shutil.rmtree(root)
    return {"items":[{"id":job["id"], **results[job["id"]]} for job in profile.get("jobs", [])]}


def process_jasna(profile, cancel_path=None):
    operation = profile.get("operation", "process")
    executable = Path(profile.get("executable", ""))
    if not executable.is_absolute() or not executable.is_file(): raise ValueError("请选择官方 Jasna 程序")
    if profile.get("detectionMode","off")!="off" and operation=="process":
        if Path(profile.get("input","")).suffix.lower() not in IMAGE_SUFFIXES:raise ValueError("自动检测补检仅支持图片文件，请逐张加入图片，不直接处理文件夹或视频")
        identifier=profile.get("jobId","single")
        result=jasna_batch({**profile,"jobs":[{"id":identifier,"input":profile["input"]}]})["items"][0]
        if result.get("error"):raise RuntimeError(result["error"])
        return {key:value for key,value in result.items() if key!="id"}
    if operation in ("help", "version", "activation-status", "activate"):
        arguments = {"help": ["--help"], "version": ["--version"], "activation-status": ["--activation-status"]}
        code_value = str(profile.get("licenseCode", "")).strip()
        if operation == "activate":
            if not code_value: raise ValueError("请填写许可证码")
            args = ["--license-code", code_value] + (["--online"] if profile.get("online") else [])
        else: args = arguments[operation]
        # Credentials are never returned in task history or progress.
        code, logs = run_jasna_command([str(executable), *args], executable.parent, (code_value,) if code_value else ())
        if code_value: logs = logs.replace(code_value, "[许可证码]")
        if code: raise RuntimeError("官方 Jasna 执行失败。" + logs[-6000:])
        return {"path": "", "paths": [], "log": logs}
    if operation == "batch": return jasna_batch(profile)
    if operation == "models": return jasna_models(profile)
    if operation == "download-detector": return jasna_download_detector(profile, cancel_path)
    if operation == "queue-complete": return jasna_queue_complete(profile)
    if operation == "image-preview": return jasna_preview(profile)
    if operation == "image-preview-batch": return jasna_preview_batch(profile)
    if operation == "save-preview": return jasna_save_preview(profile)
    if operation == "delete-preview": return jasna_delete_preview(profile)
    if operation == "list-folder":
        source=Path(profile.get("input",""))
        if not source.is_absolute() or not source.is_dir(): raise ValueError("请选择存在的文件夹")
        return {"paths":[str(path) for path in sorted(source.rglob("*")) if path.is_file() and path.suffix.lower() in IMAGE_SUFFIXES+VIDEO_SUFFIXES]}
    if operation == "plan": return jasna_plan(profile)
    if operation not in ("process","stream","benchmark"): raise ValueError("不支持的 Jasna 操作")
    source = Path(profile.get("input",""))
    if operation != "benchmark" and (not source.is_absolute() or not source.exists()): raise ValueError("请选择存在的图片、视频或文件夹")
    if operation == "process" and source.is_dir():
        destination=Path(profile.get("outputDirectory",""))/(source.name+"_restored")
        if not destination.is_absolute() or destination.resolve().is_relative_to(source.resolve()): raise ValueError("输出目录不能位于输入文件夹内")
        files=[path for path in sorted(source.rglob("*")) if path.is_file() and path.suffix.lower() in IMAGE_SUFFIXES+VIDEO_SUFFIXES]
        result=jasna_batch({**profile,"sameAsInput":False,"jobs":[{
            "id":str(profile.get("jobId",profile.get("promptId","")))+":"+str(path.relative_to(source)),
            "input":str(path),"outputDirectory":str(destination/path.relative_to(source).parent)} for path in files]},report_items=False)
        paths=[path for item in result["items"] for path in item.get("paths",[])]
        errors=[item["error"] for item in result["items"] if item.get("error")]
        if errors: raise RuntimeError("文件夹中部分文件处理失败："+"\n".join(errors)[-6000:])
        return {"path":str(destination),"paths":paths,"skipped":not paths,"log":f"文件夹处理完成：{len(files)} 个文件"}
    if operation == "process":
        plan=profile.get("_queuePlan") or jasna_plan(profile)
        if plan.get("skipped"): return {"path":plan["path"],"paths":[],"skipped":True,"log":"按策略跳过"}
        if plan.get("stale") and "manifest" not in plan: raise ValueError("旧进度与当前任务不一致，请选择重新开始或跳过")
        output=Path(plan["path"]);output.parent.mkdir(parents=True,exist_ok=True)
        args=plan["arguments"]
        if "--working-directory" in args:
            index=args.index("--working-directory");del args[index:index+2]
        if not plan["image"]: args += ["--working-directory",plan["work"]]
        batch = plan.get("batch")
        command=[str(executable),"--input",batch["input"] if batch else str(source),"--output",batch["output"] if batch else str(output),*args]
        jasna_write_manifest(plan,"running")
    else:
        if operation == "stream" and (source.is_dir() or source.suffix.lower() in IMAGE_SUFFIXES): raise ValueError("流媒体仅支持单个视频")
        args=jasna_arguments(profile,operation=operation)
        command=[str(executable),"--benchmark"] if operation=="benchmark" else [str(executable),"--input",str(source),"--stream"]
        command+=args
    if "--log-level" not in command: command += ["--log-level","info"]
    decoder=profile.get("decoder","auto")
    if decoder not in ("auto","vali","pyav-hw","pyav-sw"): raise ValueError("无效的视频解码器")
    emit("status","官方 Jasna 正在处理文件",sys.__stdout__)
    try:
        if operation=="process" and plan["image"] and jasna_preprocess_settings(profile)["mode"]!="none": code,logs=jasna_render_image(profile,source,output,plan["variants"])
        elif "decoder" in profile: code,logs=run_jasna_command(command,executable.parent,environment={**os.environ,"JASNA_DECODE_BACKEND":decoder})
        else: code,logs=run_jasna_command(command,executable.parent)
        if code: raise RuntimeError("官方 Jasna 执行失败。"+logs[-6000:])
        paths=[]
        if operation=="process":
            expected=jasna_publish_batch(plan) if plan.get("batch") else jasna_variant_paths(output,plan["variants"])
            paths=[str(path) for path in expected if path.is_file()]
            if len(paths)!=len(expected): raise RuntimeError("官方 Jasna 未生成全部结果，请检查其检测、授权和模型日志")
            if plan["image"] and not plan.get("batch"):jasna_preserve_image_alpha(source,paths)
            if not plan["image"]: logs = jasna_video_command(profile,source,output,logs)
            jasna_write_manifest(plan,"done")
            jasna_release_batch_input(plan)
        return {"path":paths[0] if paths else "","paths":paths,"log":logs,
                **(jasna_output_report(profile,paths) if operation=="process" and paths and plan["image"] else {})}
    except Exception:
        if operation=="process": jasna_write_manifest(plan,"failed")
        raise


def restore(image, mask, regions, profile):
    engine = profile["engine"]
    if engine == "aletheia":
        from decensor import decensor
        return decensor(image, image, is_mosaic=True, repair_mask=mask), None
    if engine == "hentai":
        from detector import detect_image
        found = detect_image(np.asarray(image.convert("RGB")))
        boxes = [[int(x), int(y), int(r), int(b)] for (y,x,b,r), cls in
                 zip(found["rois"], found["class_ids"]) if int(cls) == 2]
        result = image.copy()
        draw = ImageDraw.Draw(result)
        for box in boxes:
            draw.rectangle(box, outline=(255, 60, 60, 255), width=2)
        result.putalpha(image.getchannel("A"))
        return result, boxes
    target = 256 if engine in ("deepcreampy", "lada") else 512
    if engine == "deepcreampy":
        from predict import predict
    else:
        import torch
        device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
        torch.manual_seed(int(profile.get("seed", 1)))
        if engine == "codeformer":
            from basicsr.archs.codeformer_arch import CodeFormer
            model = CodeFormer(dim_embd=512, codebook_size=512, n_head=8, n_layers=9,
                               connect_list=["32", "64", "128"]).to(device)
            checkpoint = torch.load("weights/CodeFormer/codeformer_inpainting.pth", map_location="cpu")
            model.load_state_dict(checkpoint["params_ema"])
            model.eval()
        elif engine == "lada":
            from lada.models.basicvsrpp.inference import load_model
            from lada.restorationpipeline.basicvsrpp_mosaic_restorer import BasicvsrppMosaicRestorer
            model = BasicvsrppMosaicRestorer(load_model(None, profile["weights"], device, False), device, False)
    result = image.copy()
    for crop, local, bounds in crops(image, regions, mask, target):
        pixels = np.asarray(crop).copy()
        if engine == "deepcreampy":
            inputs = pixels.astype(np.float32)[None] / 127.5 - 1
            known = np.repeat((~local)[None,:,:,None], 3, axis=3).astype(np.uint8)
            output = predict(inputs[0], known[0], is_mosaic=True)
            if not np.isfinite(output).all():
                raise ValueError("模型返回了非有限像素，请检查该环境的模型和运行设备")
            generated = Image.fromarray(np.clip((output+1)*127.5, 0, 255).astype(np.uint8))
        elif engine == "codeformer":
            pixels[local] = 255
            tensor = torch.from_numpy(pixels).permute(2,0,1).float()[None].to(device) / 127.5 - 1
            with torch.inference_mode():
                output = model(tensor, w=1, adain=False)[0][0]
            generated = Image.fromarray(((output.permute(1,2,0).cpu().clamp(-1,1).numpy()+1)*127.5).astype(np.uint8))
        elif engine == "lada":
            tensor = torch.from_numpy(pixels[:,:,::-1].copy()).to(device)
            # Single-image experiment: repeated frames add no temporal information.
            output = model.restore([tensor, tensor, tensor])[1].cpu().numpy()[:,:,::-1]
            generated = Image.fromarray(output)
        generated = generated.resize((bounds[2]-bounds[0], bounds[3]-bounds[1]), Image.Resampling.LANCZOS)
        result.paste(generated, bounds[:2])
    return paste_selected(image, result, mask), None


def jasna_scheme_source(original, profile):
    root=jasna_state_directory(profile)/"scheme-inputs";root.mkdir(parents=True,exist_ok=True)
    encoded=io.BytesIO();original.save(encoded,"PNG")
    content=encoded.getvalue();source=root/(hashlib.sha256(content).hexdigest()+".png")
    if not source.is_file():
        temporary=source.with_suffix("."+uuid.uuid4().hex+".tmp")
        try: temporary.write_bytes(content);temporary.replace(source)
        finally: temporary.unlink(missing_ok=True)
    return source


def jasna_scheme_result(source, generated, text_boxes=None):
    with Image.open(source) as image, image.convert("RGBA") as original:
        mask = np.asarray(original)[:, :, 3] > 0 if text_boxes is None else selected_mask(original, [{"box": box} for box in text_boxes])
        with Image.open(generated) as image, paste_selected(original, image, mask) as result:
            if text_boxes is not None:
                before, after = np.asarray(original), np.asarray(result)
                for index, (left, top, right, bottom) in enumerate(text_boxes, 1):
                    if np.array_equal(before[top:bottom, left:right], after[top:bottom, left:right]):
                        raise ValueError(f"Jasna 未修复第 {index} 个文字框的背景，请检查选区")
            output=io.BytesIO();result.save(output,"PNG")
    return {"image":base64.b64encode(output.getvalue()).decode("ascii")}


def jasna_scheme_image(data):
    profile={**data["profile"],"imageRegions":[region["box"] for region in data.get("regions",[])] if (jasna_preprocess_settings(data["profile"]).get('maskGuided') or jasna_preprocess_settings(data["profile"])["mode"] in ("regions","hybrid","remosaic")) else []}
    original=Image.open(io.BytesIO(base64.b64decode(data["image"],validate=True))).convert("RGBA")
    if int(profile.get("cli",{}).get("--sd15-variants",1)) != 1:
        raise ValueError("方案测试每次比较一张结果，请将变体数量设为 1")
    source=jasna_scheme_source(original,profile)
    preview=jasna_preview({**profile,"input":str(source)})
    if profile.get("gameRedraw"):
        detection = preview["detection"]
        if not detection["matchedTargets"]:
            raise ValueError("Jasna 未识别到蒙版内的马赛克，请复核蒙版")
        mask = selected_mask(original, data["regions"])
        for left, top, right, bottom in profile.get("keep", []):
            mask[max(0,top):max(0,bottom), max(0,left):max(0,right)] = False
        with Image.open(preview["path"]) as generated:
            result = paste_selected(original, generated, mask)
        if np.array_equal(np.asarray(result), np.asarray(original)):
            raise ValueError("Jasna 未产生可采用的蒙版内修复结果，请复核")
        output = io.BytesIO()
        result.save(output, "PNG")
        emit("status", preview["log"], sys.__stdout__)
        return {"image":base64.b64encode(output.getvalue()).decode("ascii"),"detection":detection}
    return {**jasna_scheme_result(source,preview["path"]),"log":preview["log"],**{key:preview[key] for key in ("detection","detectionOnly","detected") if key in preview}}


def jasna_scheme_image_batch(profile):
    if int(profile.get("cli",{}).get("--sd15-variants",1)) != 1:
        raise ValueError("方案测试每次比较一张结果，请将变体数量设为 1")
    uploads=(jasna_state_directory(profile)/"scheme-uploads").resolve()
    text_background = profile.get("textBackground") is True
    if text_background and profile.get("detectionMode") != "mask-repair":
        raise ValueError("Jasna 文字背景修复需要蒙版优先修复模式")
    prepared, missing, outcomes, staged = {}, {}, {}, set()
    def event(identifier, **value):
        emit("status", "JASNA_SCHEME_ITEM " + json.dumps({"id":identifier,**value},ensure_ascii=True),sys.__stdout__)
    def complete(identifier, error=None, generated=None, cached=False, detection=None, detection_only=False):
        if identifier in outcomes: return
        plan=prepared.get(identifier,{}).get("plan")
        try:
            if plan:
                plan["root"].mkdir(parents=True,exist_ok=True)
                (plan["root"]/("scheme-"+plan["key"]+".json")).write_text(json.dumps({"source":str(plan["source"].resolve()),"identity":plan["identity"].name}),encoding="utf-8")
            if error: raise RuntimeError(error)
            item=prepared[identifier];plan=item["plan"]
            text_boxes = item["imageRegions"] if text_background else None
            if text_background:
                count = len(text_boxes)
                if detection_only or not count or not detection or detection.get("matchedTargets") != count:
                    raise ValueError("Jasna 未命中全部文字框，请检查所选区域")
            result=jasna_scheme_result(plan["source"],generated or plan["output"],text_boxes)
            if detection:result.update(detection=detection,detected=detection["boxes"],detectionOnly=detection_only)
            if generated: Path(generated).replace(plan["output"])
            jasna_write_preview_index(plan)
        except Exception as failure: result={"error":str(failure)}
        result["cached"]=bool(cached and "error" not in result)
        if plan: result["cacheKey"]=plan["key"]
        outcomes[identifier]={"id":identifier,**{key:value for key,value in result.items() if key!="image"}}
        event(identifier,result=result)
    try:
        for job in profile.get("jobs",[]):
            identifier=job["id"]
            try:
                path=Path(job["input"])
                if path.resolve().parent != uploads: raise ValueError("批处理图片必须位于 Jasna 暂存目录")
                staged.add(path)
                with Image.open(path) as image: original=image.convert("RGBA")
                source=jasna_scheme_source(original,profile)
                regions=[region["box"] for region in job.get("regions",[])] if (jasna_preprocess_settings(profile).get('maskGuided') or jasna_preprocess_settings(profile)["mode"] in ("regions","hybrid","remosaic")) else []
                plan=jasna_preview_plan({**profile,"input":str(source),"imageRegions":regions})
                prepared[identifier]={"plan":plan,"imageRegions":regions}
                if plan["output"].is_file() and jasna_preprocess_settings(profile)["mode"]!="automatic": complete(identifier,cached=True)
                else: missing.setdefault(plan["key"],[]).append(identifier)
            except Exception as error: complete(identifier,error)
    finally:
        for path in staged: path.unlink(missing_ok=True)
    jobs=[]; aliases={}
    generated_root=jasna_state_directory(profile)/"image-previews"/(".scheme-batch-"+uuid.uuid4().hex)
    for identifiers in missing.values():
        identifier=identifiers[0];plan=prepared[identifier]["plan"]
        aliases[identifier]=identifiers
        jobs.append({"id":identifier,"input":str(plan["source"]),"outputDirectory":str(generated_root),"imageRegions":prepared[identifier]["imageRegions"],
                     "cli":{**profile.get("cli",{}),"--output-pattern":plan["key"]+".png"}})
    def on_item(value):
        identifiers=aliases[value["id"]]
        for identifier in identifiers:
            if value.get("running"): event(identifier,running=True)
        if "result" in value:
            result=value["result"];first=identifiers[0]
            complete(first,result.get("error"),result.get("path"),detection=result.get("detection"),detection_only=result.get("detectionOnly",False))
            for identifier in identifiers[1:]: complete(identifier,outcomes[first].get("error"),detection=result.get("detection"),detection_only=result.get("detectionOnly",False))
    started=time.monotonic()
    try:
        if jobs:
            jasna_batch({**profile,"jobs":jobs,"sameAsInput":False,"fileConflict":"overwrite","outdatedProgress":"start_over"},on_item=on_item)
    finally:
        if generated_root.exists(): shutil.rmtree(generated_root)
    seconds=time.monotonic()-started
    for identifiers in aliases.values():
        for identifier in identifiers:
            outcomes[identifier]["seconds"]=seconds
            if len(jobs)>1: outcomes[identifier]["timingScope"]="batch"
    return {"items":[outcomes[job["id"]] for job in profile.get("jobs",[])]}

def jasna_discard_scheme_uploads(profile):
    upload_id = profile.get("uploadId", "")
    if not isinstance(upload_id, str) or not re.fullmatch(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", upload_id):
        raise ValueError("Jasna 批次暂存标识无效")
    root = jasna_state_directory(profile).resolve()
    uploads = root / "scheme-uploads"
    if uploads.resolve().parent != root:
        raise ValueError("Jasna 批次暂存目录无效")
    removed = 0
    for path in uploads.glob(upload_id + "-*.bin"):
        if re.fullmatch(re.escape(upload_id) + r"-[0-9a-f]{64}\.bin", path.name) and (path.is_file() or path.is_symlink()):
            path.unlink(missing_ok=True)
            removed += 1
    return {"removed": removed}

def jasna_delete_scheme_cache(profile):
    state=jasna_state_directory(profile)
    root=(state/"image-previews").resolve()
    inputs=(state/"scheme-inputs").resolve()
    keys=set(profile.get("cacheKeys",[]));protected=set(profile.get("protectedKeys",[]));owned={}
    for key in keys|protected:
        if not isinstance(key,str) or not re.fullmatch(r"[0-9a-f]{64}",key): raise ValueError("方案测试缓存标识无效")
    for source in profile.get("legacySources",[]):
        with Image.open(io.BytesIO(base64.b64decode(source["image"],validate=True))) as image:
            path=jasna_scheme_source(image.convert("RGBA"),profile)
        for configuration in source["configurations"]:
            options=configuration["options"];seed=configuration["seed"]
            plan=jasna_preview_plan({**profile,**options,"executable":profile["executable"],"stateDirectory":str(state),"input":str(path),"seed":seed,
                "cli":{**options.get("cli",{}),"--sd15-seed":str(seed)}})
            keys.add(plan["key"]);owned[plan["key"]]=plan["identity"]
    keys-=protected
    for key in keys:
        marker=root/("scheme-"+key+".json")
        if marker.is_file():
            record=json.loads(marker.read_text(encoding="utf-8"))
            if Path(record["source"]).resolve().parent!=inputs or not re.fullmatch(r"identity-[0-9a-f]{64}\.json",record["identity"]): raise ValueError("方案测试缓存索引无效")
            owned[key]=root/record["identity"]
        if key not in owned and (root/(key+".png")).exists(): raise ValueError("只能清理方案测试生成的结果缓存")
    for key in keys:
        (root/(key+".png")).unlink(missing_ok=True)
        if key in owned: owned[key].unlink(missing_ok=True)
        (root/("scheme-"+key+".json")).unlink(missing_ok=True)
    return {"removed":len(keys)}

def run_unmeasured(data):
    profile = data["profile"]
    global JASNA_SCHEMA,JASNA_DETECTION_SOURCES
    JASNA_DETECTION_SOURCES=data.get("jasnaDetectionSources") or {}
    if data.get("jasnaSchema"): JASNA_SCHEMA = json.loads(data["jasnaSchema"])
    if profile.get("engine")=="jasna" and profile.get("operation")=="delete-scheme-cache":
        emit("result",jasna_delete_scheme_cache(profile));return
    if profile.get("engine")=="jasna" and profile.get("operation")=="discard-scheme-uploads":
        emit("result",jasna_discard_scheme_uploads(profile));return
    sys.path.insert(0, str(Path.cwd()))
    if profile.get("packages"):
        import site
        site.addsitedir(profile["packages"])
    missing = [name for name in requirements(profile["engine"]) if not Path(name).is_file()]
    if profile["engine"] == "jasna":
        executable = profile.get("executable", "")
        if not executable or not Path(executable).is_absolute() or not Path(executable).is_file():
            missing.append("官方 Jasna 程序")
    if profile["engine"] == "lada":
        weight = profile.get("weights", "")
        valid = bool(weight) and Path(weight).is_file()
        if not valid:
            missing.append("模型权重路径")
    if profile.get("inspect"):
        authorization = None
        if profile["engine"] == "jasna" and not missing:
            code, message = run_jasna_command([profile["executable"], "--activation-status"], Path(profile["executable"]).parent)
            if code:
                missing.append("官方授权检查失败：" + message[-1200:])
            else:
                authorization = message.strip() or "已激活（由官方验证）"
        emit("result", {"ready": not missing, "missing": missing, "authorization": authorization})
        return
    if missing:
        raise ValueError("缺少文件：" + "、".join(missing))
    if profile["engine"] == "jasna":
        if profile.get("operation")=="scheme-image": result=jasna_scheme_image(data)
        elif profile.get("operation")=="scheme-image-batch": result=jasna_scheme_image_batch(profile)
        else: result=process_jasna(profile,data.get("cancelPath"))
        resources=finish_jasna_resources()
        if resources is not None:result["resources"]=resources
        emit("result",result)
        return
    image = Image.open(io.BytesIO(base64.b64decode(data["image"], validate=True))).convert("RGBA")
    mask = selected_mask(image, data["regions"]) if profile["engine"] != "hentai" else None
    emit("status", "正在加载方案并处理图片")
    started = time.monotonic()
    with contextlib.redirect_stdout(sys.stderr):
        result, boxes = restore(image, mask, data["regions"], profile)
    output = io.BytesIO()
    result.save(output, "PNG")
    emit("result", {"image": base64.b64encode(output.getvalue()).decode("ascii"),
                    "boxes": boxes, "workflowMs": round((time.monotonic()-started)*1000)})


def run(data):
    global _RESOURCE_MONITOR, _RESOURCE_REPORT, _RESOURCE_BATCH
    _RESOURCE_MONITOR=None;_RESOURCE_REPORT=None
    profile=data["profile"];operation=profile.get("operation","process")
    _RESOURCE_BATCH=operation=="batch"
    enabled=profile.get("engine")=="jasna" and not profile.get("inspect") and operation in ("process","stream","benchmark","batch","image-preview","image-preview-batch","scheme-image","scheme-image-batch")
    source=data.get("resourceMonitorSource")
    if enabled and source:
        try:
            namespace={"__name__":"jasna_resources"};exec(compile(source,"<jasna_resources>","exec"),namespace)
            _RESOURCE_MONITOR=namespace["ResourceMonitor"](jasna_state_directory(profile)/"resource-runs"/uuid.uuid4().hex).start()
        except Exception as error:
            _RESOURCE_REPORT={"version":1,"status":"unavailable","samples":0,"metrics":{},"gpus":[],"issues":{"initialization":str(error)}}
            if _RESOURCE_BATCH:emit("status","JASNA_RESOURCES "+json.dumps(_RESOURCE_REPORT,ensure_ascii=True),sys.__stdout__)
    try:return run_unmeasured(data)
    finally:finish_jasna_resources("failed" if sys.exc_info()[0] else "done")


if __name__ == "__main__":
    request = json.load(sys.stdin)
    cancel_path = request.get("cancelPath")
    if cancel_path and request.get("profile", {}).get("operation") != "download-detector":
        def watch_cancel():
            while True:
                if Path(cancel_path).exists():
                    finish_jasna_resources("cancelled")
                    emit("error", "方案测试已取消", sys.__stdout__)
                    os._exit(2)
                time.sleep(.2)
        threading.Thread(target=watch_cancel, daemon=True).start()
    try:
        run(request)
    except Exception as error:
        emit("error", str(error))
