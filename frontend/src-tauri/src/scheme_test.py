"""Adapters for locally installed restoration projects. JSON-line worker protocol."""
import base64
import contextlib
import io
import json
import os
from pathlib import Path
import sys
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
            "lada": ["lada/restorationpipeline/basicvsrpp_mosaic_restorer.py"]}[engine]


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
    sys.path.insert(0, str(Path.cwd()))
    if profile.get("packages"):
        import site
        site.addsitedir(profile["packages"])
    missing = [name for name in requirements(profile["engine"]) if not Path(name).is_file()]
    if profile["engine"] == "lada":
        weight = profile.get("weights", "")
        valid = bool(weight) and Path(weight).is_file()
        if not valid:
            missing.append("模型权重路径")
    if profile.get("inspect"):
        emit("result", {"ready": not missing, "missing": missing})
        return
    if missing:
        raise ValueError("缺少文件：" + "、".join(missing))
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
