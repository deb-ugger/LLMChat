"""Exercise the backend model-directory endpoint with old and new Ollama catalogs."""
import argparse
import json
from pathlib import Path
import socket
import subprocess
import tempfile
import time
from urllib.parse import urlencode
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--backend", type=Path, default=ROOT / "backend/build/Release/llmchat-backend.exe")
    parser.add_argument("--directory", type=Path)
    parser.add_argument("--service")
    args = parser.parse_args()
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    with tempfile.TemporaryDirectory(prefix="llmchat-ollama-catalog-") as directory:
        root = Path(directory)
        (root / "config.ini").write_text(f"[General]\nport={port}\napiKey=\n", encoding="utf8")
        with (root / "backend.log").open("w", encoding="utf8") as log:
            process = subprocess.Popen([str(args.backend.resolve()), str(root)], stdout=log, stderr=log,
                                       creationflags=subprocess.CREATE_NO_WINDOW)
            try:
                base = f"http://127.0.0.1:{port}"

                def request(path, **query):
                    with urlopen(base + path + "?" + urlencode(query), timeout=10) as response:
                        return json.load(response)

                deadline = time.monotonic() + 15
                while True:
                    try:
                        request("/api/settings")
                        break
                    except OSError:
                        if time.monotonic() >= deadline or process.poll() is not None:
                            raise RuntimeError("Test backend failed to start")
                        time.sleep(.1)

                def manifest(relative, value):
                    file = root / "models" / relative
                    file.parent.mkdir(parents=True, exist_ok=True)
                    file.write_text(json.dumps(value), encoding="utf8")

                manifest("manifests/registry.ollama.ai/library/known/latest", {"layers": []})
                manifest("manifests-v2/ollama.com/library/known/latest", {"layers": []})
                manifest("manifests-v2/ollama.com/library/new/14b", {"layers": []})
                manifest("manifests-v2/ollama.com/library/vision/4b", {"manifests": [{"runner": "llamacpp", "format": "gguf"}]})
                manifest("manifests-v2/hf.co/team/custom/Q8_0", {"layers": []})
                manifest("manifests-v2/ollama.com/library/remote/cloud", {"layers": []})
                expected = ["hf.co/team/custom:Q8_0", "known:latest", "new:14b", "vision:4b"]
                actual = request("/api/llm/ollama/models", directory=str(root / "models"))
                assert actual == expected, actual
                assert request("/api/llm/ollama/models", directory=str(root)) == expected
                for file in (root / "models/manifests").rglob("*"):
                    if file.is_file():
                        file.unlink()
                (root / "models/manifests/registry.ollama.ai/library/known").rmdir()
                (root / "models/manifests/registry.ollama.ai/library").rmdir()
                (root / "models/manifests/registry.ollama.ai").rmdir()
                (root / "models/manifests").rmdir()
                assert request("/api/llm/ollama/directories", directory=str(root / "models"))["valid"] is True
                assert request("/api/llm/ollama/models", directory=str(root / "models")) == expected
                print("PASS old/new catalogs, deduplication, registry aliases, manifest lists, v2-only directories and cloud filtering")
                if args.directory:
                    actual = request("/api/llm/ollama/models", directory=str(args.directory))
                    print("Installed directory:", len(actual), "models")
                    assert "minicpm-v4-ms:q4km" in actual
                    assert "qwen3-14b-ms:q4km" in actual
                    if args.service:
                        served = request("/api/llm/ollama/models", apiUrl=args.service)
                        assert set(actual) == set(served), {"directoryOnly": list(set(actual) - set(served)), "serviceOnly": list(set(served) - set(actual))}
                        print("PASS installed-directory and actual-service model sets match")
            finally:
                if process.poll() is None:
                    process.terminate()
                    process.wait(timeout=10)


if __name__ == "__main__":
    main()
