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

import numpy as np
from PIL import Image, ImageDraw


def emit(kind, value, output=None):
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
IMAGE_SUFFIXES = (".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff")
VIDEO_SUFFIXES = (".mp4", ".mkv", ".avi", ".mov", ".wmv", ".flv", ".webm")


def run_jasna_command(command, directory, secrets=()):
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    tail = bytearray()
    started = time.monotonic()
    with subprocess.Popen(command, cwd=directory, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT, creationflags=flags) as process:
        def drain():
            while True:
                chunk = os.read(process.stdout.fileno(), 4096)
                if not chunk: break
                tail.extend(chunk)
                del tail[:-65536]
                text = chunk.decode("utf-8", errors="replace")
                for secret in secrets: text = text.replace(secret, "[许可证码]")
                for line in text.replace("\r", "\n").splitlines()[-12:]:
                    if line.strip() and not secrets: emit("status", line[-1200:], sys.__stdout__)
        reader = threading.Thread(target=drain)
        reader.start()
        while True:
            try:
                code = process.wait(timeout=5)
                break
            except subprocess.TimeoutExpired:
                emit("status", f"官方 Jasna 处理中 · {round(time.monotonic()-started)} 秒", sys.__stdout__)
        reader.join()
    logs = tail.decode("utf-8", errors="replace")
    for secret in secrets: logs = logs.replace(secret, "[许可证码]")
    return code, logs


def jasna_values(profile):
    if not JASNA_SCHEMA: raise ValueError("Jasna 接口清单未加载")
    values = {"--image-restoration-model-name": "sd-15-jav", "--sd15-steps": profile.get("steps", 25), "--sd15-strength": profile.get("strength", .6),
              "--sd15-seed": profile.get("seed", 1), "--restoration-model-name": profile.get("model", "basicvsrpp"),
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
        if key not in values: continue
        if scope == "image" and not (image or folder): continue
        if scope == "video" and not video: continue
        if scope == "folder" and not folder: continue
        if scope == "stream" and operation != "stream": continue
        if scope == "benchmark" and operation != "benchmark": continue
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


def process_jasna(profile):
    operation = profile.get("operation", "process")
    executable = Path(profile.get("executable", ""))
    if not executable.is_absolute() or not executable.is_file(): raise ValueError("请选择官方 Jasna 程序")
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
    if operation not in ("process", "stream", "benchmark"): raise ValueError("不支持的 Jasna 操作")
    source = Path(profile.get("input", ""))
    if operation != "benchmark" and (not source.is_absolute() or not source.exists()):
        raise ValueError("请选择存在的图片、视频或文件夹")
    folder = operation != "benchmark" and source.is_dir()
    image = operation != "benchmark" and source.suffix.lower() in IMAGE_SUFFIXES and not folder
    if operation == "stream" and (folder or image): raise ValueError("流媒体仅支持单个视频")
    if operation != "benchmark" and not (folder or image or source.suffix.lower() in VIDEO_SUFFIXES):
        raise ValueError("不支持的图片或视频格式")
    args = jasna_arguments(profile, image=image, folder=folder, operation=operation)
    command = [str(executable)]
    output = None
    if operation == "benchmark": command.append("--benchmark")
    else: command += ["--input", str(source)]
    if operation == "stream": command.append("--stream")
    if operation == "process":
        directory = Path(profile.get("outputDirectory", ""))
        if not directory.is_absolute(): raise ValueError("请选择绝对路径的输出目录")
        # A stable token lets official LTX/range checkpoints be reused after interruption.
        token = str(profile.get("outputToken", profile["promptId"]))
        if not token or any(c not in "0123456789abcdef-" for c in token.lower()): raise ValueError("结果编号无效")
        values = jasna_values(profile)
        extension = ".png" if image else ".mp4" if values.get("--fmp4") else ".mkv"
        output = directory / (source.stem + ".jasna-" + token[:8] + ("" if folder else extension))
        variants = int(values.get("--sd15-variants", 1)) if image else 1
        expected = [output.with_stem(output.stem + f"_v{i}") for i in range(1, variants+1)] if variants > 1 else [output]
        if any(path.exists() for path in expected) and not profile.get("resume"):
            raise ValueError("结果文件已存在，请重新运行以生成新的结果文件")
        if output.resolve() == source.resolve(): raise ValueError("输出不能覆盖输入")
        if folder and (output.resolve().is_relative_to(source.resolve())): raise ValueError("输出目录不能位于输入文件夹内")
        directory.mkdir(parents=True, exist_ok=True)
        command += ["--output", str(output)]
    command += args
    if "--log-level" not in command: command += ["--log-level", "info"]
    emit("status", "官方 Jasna 正在处理文件", sys.__stdout__)
    code, logs = run_jasna_command(command, executable.parent)
    if code: raise RuntimeError("官方 Jasna 执行失败。" + logs[-6000:])
    paths = []
    if output is not None:
        if folder:
            paths = [str(path) for path in sorted(output.rglob("*")) if path.is_file() and path.suffix.lower() in IMAGE_SUFFIXES + VIDEO_SUFFIXES] if output.is_dir() else []
        else:
            paths = [str(path) for path in expected if path.is_file()]
            if len(paths) != len(expected): raise RuntimeError("官方 Jasna 未生成全部结果，请检查其检测、授权和模型日志")
        if not paths: raise RuntimeError("官方 Jasna 未生成结果，请检查其检测、授权和模型日志")
    return {"path": str(output) if folder else (paths[0] if paths else ""), "paths": paths, "log": logs,
            "unchanged": "No mosaics detected" in logs and not folder}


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


def run(data):
    profile = data["profile"]
    global JASNA_SCHEMA
    if data.get("jasnaSchema"): JASNA_SCHEMA = json.loads(data["jasnaSchema"])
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
        emit("result", process_jasna(profile))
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


if __name__ == "__main__":
    request = json.load(sys.stdin)
    cancel_path = request.get("cancelPath")
    if cancel_path:
        def watch_cancel():
            while True:
                if Path(cancel_path).exists():
                    emit("error", "方案测试已取消", sys.__stdout__)
                    os._exit(2)
                time.sleep(.2)
        threading.Thread(target=watch_cancel, daemon=True).start()
    try:
        run(request)
    except Exception as error:
        emit("error", str(error))
