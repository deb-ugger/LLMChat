"""Prepare free local scheme-test adapters and their model files."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1] / "assets/scheme-tests"


def request(url):
    return urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "LLMChat-scheme-tests"}), timeout=60)


def download(url, path):
    if path.is_file() and path.stat().st_size:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    print("Downloading", path.name, flush=True)
    partial = path.with_name(path.name + ".part")
    with request(url) as source, partial.open("wb") as target:
        shutil.copyfileobj(source, target, length=1024*1024)
    partial.replace(path)


def checkout(repo, branch, name):
    path = ROOT / name
    marker = path / ".llmchat-source.json"
    if marker.is_file():
        return path
    print("Preparing source", repo, flush=True)
    ref = subprocess.check_output(["git", "ls-remote", "https://github.com/" + repo + ".git", "refs/heads/" + branch], text=True)
    sha = ref.split()[0]
    archive = ROOT / (name + ".zip")
    download("https://codeload.github.com/" + repo + "/zip/" + sha, archive)
    path.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive) as zipped:
        for item in zipped.infolist():
            relative = Path(*Path(item.filename).parts[1:])
            if not relative.parts:
                continue
            target = (path / relative).resolve()
            if not target.is_relative_to(path.resolve()):
                raise ValueError("Archive path escapes source directory")
            if item.is_dir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with zipped.open(item) as source, target.open("wb") as destination:
                    shutil.copyfileobj(source, destination)
    marker.write_text(json.dumps({"repository": repo, "commit": sha}), encoding="utf-8")
    archive.unlink()
    return path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--python", required=True, type=Path)
    args = parser.parse_args()
    ROOT.mkdir(parents=True, exist_ok=True)
    al = checkout("Cec1c/Aletheia-Lens", "main", "aletheia")
    cf = checkout("sczhou/CodeFormer", "master", "codeformer")
    la = checkout("ladaapp/lada", "main", "lada")
    packages = ROOT / "python-packages"
    requirements = ["onnxruntime", "flatbuffers", "coloredlogs", "humanfriendly", "addict", "yapf",
                    "lmdb", "future", "lpips", "gdown", "mmengine==0.10.7", "termcolor", "ultralytics==8.4.4", "wcwidth",
                    "platformdirs", "rich", "markdown-it-py", "mdurl"]
    module_names = {"markdown-it-py": "markdown_it"}
    missing = [requirement for requirement in requirements if not
               (packages / module_names.get(requirement, requirement.split("==")[0])).exists()]
    if missing:
        subprocess.run([str(args.python), "-m", "pip", "install", "--target", str(packages), "--only-binary=:all:",
                        "--no-deps", *missing], check=True)
    version_file = cf / "basicsr/version.py"
    if not version_file.is_file():
        version = "0.1.0"
        revision = json.loads((cf / ".llmchat-source.json").read_text())["commit"]
        version_file.write_text("__version__ = " + repr(version) + "\n__gitsha__ = " + repr(revision) + "\n", encoding="utf-8")
    download("https://github.com/Cec1c/Aletheia-Lens/releases/download/models-v1/weights.onnx", al / "models/mrcnn/weights.onnx")
    download("https://github.com/sczhou/CodeFormer/releases/download/v0.1.0/codeformer_inpainting.pth", cf / "weights/CodeFormer/codeformer_inpainting.pth")
    weights = la / "model_weights/lada_mosaic_restoration_model_generic_v1.2.pth"
    download("https://huggingface.co/ladaapp/lada/resolve/main/lada_mosaic_restoration_model_generic_v1.2.pth", weights)
    common = {"python": str(args.python.resolve()), "packages": str(packages.resolve()), "weights": ""}
    environments = {name: {**common, "project": str(al.resolve())} for name in ("aletheia", "deepcreampy", "hentai")}
    environments["codeformer"] = {**common, "project": str(cf.resolve())}
    environments["lada"] = {**common, "project": str(la.resolve()), "weights": str(weights.resolve())}
    pending = ROOT / "environments.pending.json"
    pending.write_text(json.dumps(environments, ensure_ascii=False, indent=2), encoding="utf-8")
    pending.replace(ROOT / "environments.json")
    print("Configured", ", ".join(environments), flush=True)


if __name__ == "__main__":
    main()
