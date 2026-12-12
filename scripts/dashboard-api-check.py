"""Compare raw and grouped dashboard responses using a disposable Windows sidecar."""
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from urllib.request import ProxyHandler, build_opener


def check(base):
    client = build_opener(ProxyHandler({}))

    def get(path):
        with client.open(base + path, timeout=3) as response:
            return json.load(response)

    raw = get("output-log?full=1")
    parsed = get("output-log?full=1&format=records")
    assert "records" not in raw and "text" not in parsed
    assert parsed["lineCount"] == 3 and parsed["incomplete"]
    assert parsed["records"] == [json.loads(row) for row in raw["text"].splitlines() if row != "broken"]
    assert [row["id"] for row in parsed["records"]] == ["old", "new"]
    tail = get("output-log?lines=1&format=records")
    assert tail["records"] == parsed["records"][-1:] and not tail["incomplete"]
    report = "usage/report?from=2026-10-01&to=2026-10-01&pageSize=20"
    original, hourly = get(report), get(report + "&chartInterval=hour")
    for key in ("summary", "events", "pagination"):
        assert original[key] == hourly[key], key
    minutes, hours = original["chart"], hourly["chart"]
    assert len(minutes) == 120 and len(hours) == 2, (len(minutes), len(hours))
    for hour in hours:
        rows = [row for row in minutes if row["time"][:2] == hour["time"][:2]]
        for key in ("requests", "okCount", "failCount", "supplementCount", "promptTokens",
                    "completionTokens", "cacheReadTokens", "cacheWriteTokens", "totalTokens", "cost"):
            assert hour[key] == sum(row[key] for row in rows), key
    print("PASS log archive, malformed row, tail, pagination, summary and 120 minutes -> 2 hours")


def run(directory, binary):
    exe = shutil.copyfile(binary, directory / "backend.exe")
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        host, port = probe.getsockname()
    (directory / "config.ini").write_text(f"[General]\nport={port}\n", encoding="utf8")
    (directory / "app-output.jsonl.bak").write_bytes(b'{"id":"old","text":"archive"}')
    (directory / "app-output.jsonl").write_bytes('broken\n{"id":"new","text":"北の村"}\n'.encode())
    with (directory / "usage-events.jsonl").open("w", encoding="utf8") as log:
        for i in range(120):
            at = f"{9+i//60:02}:{i%60:02}:00"
            row = dict(id=str(i), date="2026-10-01", time=at, ts="2026-10-01T"+at,
                       channel="llm", feature="chat", model="fixture", ok=i%3 == 0,
                       requestType="supplement" if i%3 == 1 else "", promptTokens=15,
                       cacheReadTokens=5, cacheWriteTokens=1, completionTokens=4, totalTokens=19)
            print(json.dumps(row), file=log)
    base = f"http://{host}:{port}/api/"
    options = dict(cwd=directory, creationflags=subprocess.CREATE_NO_WINDOW,
                   env=dict(os.environ, LOCALAPPDATA=str(directory)))
    with subprocess.Popen([sys.executable, "-I", "-c", "import sys; sys.stdin.read()"],
                          stdin=subprocess.PIPE, **options) as parent:
        with subprocess.Popen([exe, "--serve", "--parent-pid", str(parent.pid)], **options) as child:
            try:
                print(f"start={time.time()} parent={parent.pid} backend={child.pid} port={port}")
                for _ in range(100):
                    if child.poll() is not None:
                        raise RuntimeError(f"Sidecar exited with {child.returncode}")
                    with socket.socket() as probe:
                        probe.settimeout(.1)
                        if probe.connect_ex((host, port)) == 0:
                            break
                    time.sleep(.05)
                check(base)
            finally:
                parent.stdin.close()
                try:
                    parent.wait(3)
                    child.wait(5)
                finally:
                    for process in (child, parent):
                        if process.poll() is None:
                            process.kill()
                            process.wait()
                with socket.socket() as probe:
                    probe.settimeout(.5)
                    assert probe.connect_ex((host, port)) != 0, port
                print(f"parent and sidecar exited, port {port} released")
                assert child.returncode == 0


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="llmchat-dashboard-") as tmp:
        run(Path(tmp), Path(sys.argv[1]).resolve(strict=True))
