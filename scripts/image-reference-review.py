"""Make blind review sheets from native compare_jasna_regions requests with clean references.

Pass --torch-hub to additionally measure calibrated LPIPS on each mask rectangle.
The hub's checkpoints directory must contain the official squeezenet1_1-b8a52dc0.pth.
"""
import argparse
import csv
import hashlib
import json
from pathlib import Path
import secrets
import sys

from PIL import Image, ImageDraw


def calibrated_lpips(hub):
    import numpy as np
    import torch
    sys.path.append(str(Path(__file__).resolve().parents[1] / "assets/scheme-tests/python-packages"))
    import lpips

    backbone = hub / "checkpoints/squeezenet1_1-b8a52dc0.pth"
    digest = hashlib.sha256(backbone.read_bytes()).hexdigest()
    if digest != "b8a52dc049b60e4b6ab68ad0df457362afab8b6304b2febdc1650a5dab4d7e7b":
        raise ValueError("SqueezeNet 1.1 checkpoint hash mismatch")
    torch.hub.set_dir(str(hub.resolve()))
    torch.set_num_threads(min(4, torch.get_num_threads()))
    weights = Path(lpips.__file__).parent / "weights/v0.1/squeeze.pth"
    calibration = hashlib.sha256(weights.read_bytes()).hexdigest()
    if calibration != "4a5350f23600cb79923ce65bb07cbf57dca461329894153e05a1346bd531cf76":
        raise ValueError("LPIPS v0.1 squeeze calibration hash mismatch")
    network = lpips.LPIPS(net="squeeze", version="0.1", model_path=str(weights), verbose=False).cpu().eval()

    @torch.inference_mode()
    def score(reference, source, result):
        if min(reference.size) < 32:
            return {"status": "skipped", "reason": "unscaled crop below 32 pixels on its shorter side"}
        clean, before, after = (torch.from_numpy(np.array(im)).permute(2, 0, 1).unsqueeze(0).float() / 255
                                for im in (reference, source, result))
        values = [network(clean, image, normalize=True).item() for image in (clean, before, after)]
        assert abs(values[0]) < 1e-8 and all(np.isfinite(values))
        return dict(zip(("self", "input", "output"), values))

    return score, {"metric": "LPIPS v0.1 squeeze", "device": "cpu", "torch": torch.__version__,
                   "scope": "unscaled RGB box crop", "backboneSha256": digest, "calibrationSha256": calibration}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("requests", type=Path)
    parser.add_argument("output", type=Path, help="new directory for blind sheets and a separate answer key")
    parser.add_argument("--torch-hub", type=Path)
    args = parser.parse_args()
    jobs = json.loads(args.requests.read_text(encoding="utf-8-sig"))
    score, metric = calibrated_lpips(args.torch_hub) if args.torch_hub else (None, None)
    args.output.mkdir(parents=True, exist_ok=False)
    sheets = args.output / "blind"
    sheets.mkdir()
    key, measurements = [], []
    for job in jobs:
        images = {}
        for role in ("reference", "source", "output"):
            with Image.open(job[role]) as im:
                images[role] = im.convert("RGB")
        width, height = images["reference"].size
        if any(im.size != (width, height) for im in images.values()):
            raise ValueError(f"Dimension mismatch for {job['id']}")
        for index, box in enumerate(job["boxes"]):
            x, y, right, bottom = box
            if not (0 <= x < right <= width and 0 <= y < bottom <= height):
                raise ValueError(f"Invalid box {box}")
            trial = f"{len(key) + 1:04d}"
            a, b = ("source", "output") if secrets.randbelow(2) else ("output", "source")
            key.append({"trial": trial, "image": job["id"], "boxIndex": index, "box": box, "A": a, "B": b})
            context = (max(0, x-12), max(0, y-12), min(width, right+12), min(height, bottom+12))
            w, h = context[2]-context[0], context[3]-context[1]
            sheet = Image.new("RGB", ((w+8)*3, h+32), "white")
            for column, (role, label) in enumerate(zip(("reference", a, b), ("Reference", "A", "B"))):
                left = column*(w+8) + 4
                sheet.paste(images[role].crop(context), (left, 25))
                ImageDraw.Draw(sheet).text((left, 5), label, fill="black")
            sheet.save(sheets / (trial + ".png"))
            if score:
                crops = (images[role].crop(box) for role in ("reference", "source", "output"))
                measurements.append({"trial": trial, **score(*crops)})
    with (sheets / "choices.csv").open("w", encoding="utf-8-sig", newline="") as file:
        writer = csv.writer(file)
        writer.writerow(["trial", "closer_to_reference_A_B_or_tie", "reason"])
        writer.writerows((row["trial"], "", "") for row in key)
    (args.output / "key.json").write_text(json.dumps(key, indent=2), encoding="utf-8")
    if score:
        (args.output / "lpips.json").write_text(json.dumps({**metric, "trials": measurements}, indent=2), encoding="utf-8")
    print(f"{len(key)} blind review sheets in {sheets}")


if __name__ == "__main__":
    main()
