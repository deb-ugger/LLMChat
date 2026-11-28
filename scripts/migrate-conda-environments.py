"""Offline migration of the installed scheme/training runtimes into Conda prefixes."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess

REPO = Path(__file__).resolve().parents[1]
DATA = REPO / "assets/scheme-tests"


def copy_tree(source, destination):
    if not source.is_dir():
        raise ValueError("Source directory is missing: " + str(source))
    print("Copying", source, "->", destination, flush=True)
    shutil.copytree(source, destination, dirs_exist_ok=True, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))


def verify(python, packages):
    code = "import json,sys;" + ";".join("import " + name for name in packages) + ";print(json.dumps({'python':sys.version.split()[0],'prefix':sys.prefix,'torch':torch.__version__}))"
    result = subprocess.run([str(python), "-B", "-X", "utf8", "-c", code], capture_output=True, text=True)
    if result.returncode:
        raise RuntimeError(result.stderr)
    print(result.stdout.strip(), flush=True)
    return json.loads(result.stdout)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--conda", type=Path, required=True)
    parser.add_argument("--envs-directory", type=Path, required=True)
    parser.add_argument("--training-base", type=Path, required=True)
    args = parser.parse_args()
    previous = json.loads((DATA / "environments.json").read_text())
    migration_file = DATA / "conda-environments.json"
    if migration_file.is_file():
        print("Migration already configured:", migration_file)
        return
    scheme_source = Path(previous["aletheia"]["python"]).parent
    training_source = REPO / "dist-portable/training-venv/Lib/site-packages"
    schemes = args.envs_directory / "llmchat-schemes-py313"
    training = args.envs_directory / "llmchat-training-py312"
    for prefix, filename in ((schemes,"schemes-py313.yml"),(training,"training-py312.yml")):
        if not (prefix / "conda-meta/history").is_file():
            subprocess.run([str(args.conda), "env", "create", "--offline", "--yes", "--prefix", str(prefix),
                            "--file", str(REPO / "environments" / filename)], check=True)
    if not (schemes / ".llmchat-runtime-copied").is_file():
        copy_tree(scheme_source / "Lib", schemes / "Lib")
        for file in scheme_source.iterdir():
            if file.is_file() and file.suffix.lower() in (".exe", ".dll", ".pyd", ".zip", ".txt"):
                shutil.copy2(file, schemes / file.name)
        (schemes / "python313._pth").write_text("python313.zip\n.\nLib\nLib/site-packages\nimport site\n", encoding="utf-8")
        copy_tree(Path(previous["aletheia"]["packages"]), schemes / "Lib/site-packages")
    if not (training / ".llmchat-runtime-copied").is_file():
        copy_tree(args.training_base, training)
        # Keep Conda's package-manager tools, while migrating the existing CPU stack.
        bootstrap = ("pip", "pip-*", "setuptools", "setuptools-*", "_distutils_hack", "pkg_resources",
                     "distutils-precedence.pth", "wheel", "wheel-*", "packaging", "packaging-*")
        def ignore(directory, names):
            patterns = ("__pycache__", "*.pyc") + (bootstrap if Path(directory) == training_source else ())
            return shutil.ignore_patterns(*patterns)(directory, names)
        shutil.copytree(training_source, training / "Lib/site-packages", dirs_exist_ok=True, ignore=ignore)
    for prefix in (schemes, training):
        code = "from pip._vendor.distlib.scripts import ScriptMaker;maker=ScriptMaker(None," + repr(str(prefix/"Scripts")) + ");maker.executable=" + repr(str((prefix / "python.exe"))) + ";maker.clobber=True;maker.make('pip = pip._internal.cli.main:main')"
        subprocess.run([str((prefix / "python.exe")), "-B", "-c", code], check=True)
    scheme_info = verify((schemes / "python.exe"), ["torch", "torchvision", "numpy", "PIL", "onnxruntime", "mmengine"])
    training_info = verify((training / "python.exe"), ["torch", "torchvision", "numpy", "PIL", "venv"])
    if not scheme_info["python"].startswith("3.13.") or not training_info["python"].startswith("3.12."):
        raise ValueError("Unexpected Python version")
    if training_info["torch"] != "2.6.0+cpu":
        raise ValueError("Unexpected CPU training torch version")
    for prefix in (schemes, training):
        (prefix / ".llmchat-runtime-copied").write_text("Local runtime verified after offline migration\n")
    cache = REPO / "dist-portable/training-venv-cache"
    if cache.is_dir():
        copy_tree(cache, training.with_name(training.name + "-cache"))
    updated = {name: {**value, "previousPython": value["python"], "python": str((schemes / "python.exe")), "packages": ""}
               for name, value in previous.items()}
    metadata = {"schemes": {"python":str((schemes / "python.exe")),"prefix":str(schemes)},
                "training": {"python":str((training / "python.exe")),"prefix":str(training),
                             "previousPython":str(REPO / "dist-portable/training-venv/Scripts/python.exe"),
                             "previousBasePython":str(args.conda.parent.parent / "python.exe")}}
    pending = DATA / "environments.pending.json"
    pending.write_text(json.dumps(updated, ensure_ascii=False, indent=2), encoding="utf-8")
    pending.replace(DATA / "environments.json")
    migration_file.write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8")
    print("Offline Conda migration completed", flush=True)


if __name__ == "__main__":
    main()
