"""Prepare or execute a small Hy-MT2/3 comparison through the portable desktop queue.

Preparation only, with no process launch or GPU query:
    python -X utf8 -B scripts/benchmark-hymt3-formal.py --out tmp/hymt3-formal --prepare-only
Run later in the main session's granted GPU window using its matching build:
    python -X utf8 -B scripts/benchmark-hymt3-formal.py --out tmp/hymt3-formal --execute

Reuses benchmark-hymt2-gpu.py for portable setup, process management and queue IPC,
and compare-text-archives.py for actual per-text archive pagination.
"""
import argparse
import contextlib
import hashlib
import json
import runpy
import socket
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace


ROOT = Path(__file__).resolve().parent.parent
MODEL_IDS = ("hf.co/tencent/Hy-MT2-7B-GGUF:Q4_K_M", "hf.co/tencent/Hy-MT3-1.8B-GGUF:Q4_K_M")
MODEL_PATHS = (Path(r"E:\Ollama\models\blobs\sha256-9f96256500f3fc1ab4d64336b58f52a949a95ad7516b0c229476eef782f9f77b"),
               ROOT / "tmp/formal-e2e-20261202/Hy-MT3-1.8B-Q4_K_M.gguf")
SAMPLING = {"temperature": 0, "seed": 111, "top_k": 1, "top_p": 1, "min_p": 0,
            "repeat_penalty": 1, "presence_penalty": 0, "frequency_penalty": 0,
            "dynatemp_range": 0, "mirostat": 0, "max_tokens": 512, "stream": False, "cache_prompt": False}
SAMPLES = (
    "上書きすると前の記録は消えます。本当に保存しますか？",
    r"\P[1]は回復薬を3個使った。防御力が下がった。",
    "鍵を持っていないなら、この扉を開けてはいけない。",
    "所持金は250Gですが、必要なのは300Gです。差額を教えてください。",
    "彼女は「戻ろう」と言ったが、私は先に灯りを消した。",
    "この薬は眠気を防ぐが、毒は治せない。",
    r"\V[4]ポイントを獲得！次のレベルまであと2ポイント。",
    "入口は北にある。南の階段は使わず、西の通路から回り込め。",
    "%1は%2を手に入れた！",
    r"\C[2]魔法の盾\C[0]は、次の攻撃を一度だけ防ぐ。",
    "「心配しないで。すぐ戻るから」\nそう言って、彼女は森の奥へ消えた。",
    "%1に話しかけると、道を教えてくれる。",
)
CONTEXT_LINES = ("傷ついた旅人がこちらへ歩いてきた。", r"\P[1]はこちらを見た。", "そのあと、静かにうなずいた。")


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def forwarded_request(original, model):
    if original.get("model") != model or original.get("stream"):
        raise ValueError("Expected a non-streaming request for the active canonical model")
    return {**original, **SAMPLING}


def check_background(messages):
    if [message["role"] for message in messages] != ["user"]:
        raise ValueError("Source-only context must use the Hy-MT background user message")
    content = messages[0]["content"]
    if not all(value in content for value in ("〖背景信息〗", "〖待翻译文本〗", "当前场景", "当前说话人", "上文片段", "下文片段")):
        raise ValueError("The real request did not preserve the selected scene background")


def task_plan(model, source=None):
    task = {"name": "Hy-MT 正式正文对照", "model": model, "lanes": 1, "rounds": 1,
            "ollama": False, "semanticReview": False}
    return {"kind": "llmchat-text-test-plan", "version": 1, "tasks": [task],
            **({"samples": [source]} if source is not None else {})}


def manifest(args):
    arms = []
    for index, (model, weight) in enumerate(zip(MODEL_IDS, args.models), 1):
        with weight.open("rb") as stream:
            if stream.read(4) != b"GGUF":
                raise ValueError("Expected an existing GGUF file: " + str(weight))
        command = [str(args.server), "--offline", "-m", str(weight), "--alias", model,
                   "--host", "127.0.0.1", "--port", str(args.port + 2), "--ctx-size", "8192",
                   "--parallel", "1", "--fit", "off", "--n-gpu-layers", "all", "--flash-attn", "on",
                   "-ctk", "f16", "-ctv", "f16", "--no-kv-unified", "--spec-type", "none", "--slots"]
        arms.append({"name": f"{index:02}-hy-mt{index + 1}", "model": model, "weight": str(weight),
                     "weightBytes": weight.stat().st_size, "serverCommand": command,
                     "qualityPlans": [task_plan(model, source) for source in SAMPLES],
                     "contextPlan": task_plan(model)})
    return {"version": 1, "desktopSource": str(args.desktop_source), "frontend": str(args.frontend),
            "sampling": SAMPLING, "slots": 1, "clientLanes": 1, "contextPerSlot": 8192,
            "samples": list(SAMPLES), "contextLines": list(CONTEXT_LINES), "selectedContext": CONTEXT_LINES[1],
            "sampleHash": fingerprint(SAMPLES), "arms": arms, "plannedSelectedSamples": 26,
            "policy": "Fresh synthetic desktop per model; sequential server lifetime; one sample per queue job prevents batching.",
            "prompt": "Matching built frontend, builtin:text/dialogue/names, common context limits; initial wire payloads must match across arms after removing model."}


def seed_project(desk, model):
    game = desk / "rpg-mz"
    commands = []
    for line in CONTEXT_LINES:
        commands += [{"code": 101, "indent": 0, "parameters": ["", 0, 0, 2, "案内人"]},
                     {"code": 401, "indent": 0, "parameters": [line]}]
    commands.append({"code": 0, "indent": 0, "parameters": []})
    write_json(game / "data/Map001.json", {"displayName": "", "events": [None, {"id": 1, "pages": [{"list": commands}]}]})
    project = game / "LLMChat-JSON"
    source = project / "work/fixture/MTool.json"
    source.parent.mkdir(parents=True)
    write_json(source, dict.fromkeys(CONTEXT_LINES, ""))
    entries = [{"id": str(index + 1), "source": line, "translation": "", "error": "", "selected": line == CONTEXT_LINES[1]}
               for index, line in enumerate(sorted(CONTEXT_LINES))]
    options = {"kind": "llm", "model": model, "source": "ja", "target": "zh-CN", "includeContext": True,
               "onlySourceLanguage": False, "skipTargetLanguage": False, "joinLines": False, "wrapMode": "keep",
               "semanticReview": False, "sceneAware": False}
    write_json(project / "text-project.json", {"sourcePath": str(source), "entries": entries, "options": options})
    write_json(project / "workflow.json", {"sourcePath": str(source), "textSkipped": False, "imagesSkipped": True})
    extra = {"llmchat-game-context-lengths": {"previous": 200, "following": 200, "previousCount": 1, "followingCount": 1},
             "llmchat-game-prompt-selection:" + str(game) + ":text":
                 {role: "builtin:" + role for role in ("text", "dialogue", "names", "textReview")}}
    bootstrap = desk / "preview/versions/benchmark/bootstrap.js"
    with bootstrap.open("a", encoding="utf-8") as stream:
        stream.write("\nfor(const [key,value] of Object.entries(" + json.dumps(extra, ensure_ascii=False) +
                     ")) localStorage.setItem(key,JSON.stringify(value));\n")
    return game


class WireProxy:
    def __init__(self, base, port, model, output):
        self.base, self.upstream, self.model, self.output = base, port + 2, model, output
        self.phase = None
        self.rows = []
        self.lock = threading.Lock()
        owner = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                self.exchange()

            def do_POST(self):
                self.exchange()

            def exchange(self):
                raw = self.rfile.read(int(self.headers.get("Content-Length", 0)))
                row = None
                if self.command == "POST" and self.path == "/v1/chat/completions":
                    original = json.loads(raw)
                    if original.get("model") != owner.model or original.get("stream") or not owner.phase:
                        self.send_error(400, "Expected the active canonical model and queue phase")
                        return
                    payload = forwarded_request(original, owner.model)
                    row = {"phase": owner.phase, "originalRequest": original, "forwardedRequest": payload}
                    raw = json.dumps(payload, ensure_ascii=False).encode()
                try:
                    status, mime, response = owner.base["request"](owner.upstream, self.command, self.path, raw or None,
                        {"Content-Type": "application/json"}, timeout=160)
                    if row is not None:
                        row.update(status=status, response=json.loads(response))
                except Exception as error:
                    status, mime, response = 502, "application/json", json.dumps({"error": str(error)}).encode()
                    if row is not None:
                        row["error"] = str(error)
                finally:
                    if row is not None:
                        with owner.lock:
                            owner.rows.append(row)
                            with (owner.output / "wire.jsonl").open("a", encoding="utf-8") as stream:
                                stream.write(json.dumps(row, ensure_ascii=False) + "\n")
                self.send_response(status)
                self.send_header("Content-Type", mime)
                self.send_header("Content-Length", str(len(response)))
                self.end_headers()
                with contextlib.suppress(BrokenPipeError, ConnectionResetError):
                    self.wfile.write(response)

            def log_message(self, *_args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", port + 1), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *_args):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)


def queue_job(base, compare, desk, scope, proxy, plan, phase, expected, output):
    write_json(output / f"{phase}-plan.json", plan)
    raw = json.dumps(plan, ensure_ascii=False)
    validation = base["cli"](desk, "validate", scope=scope, plan=raw)
    receipt = base["cli"](desk, "import", scope=scope, plan=raw)
    task, = receipt["taskIds"]
    proxy.phase = phase
    try:
        accepted = base["cli"](desk, "start", scope=scope, taskId=task)
        if not accepted.get("accepted"):
            raise RuntimeError("Queue refused " + phase + ": " + str(accepted))
        deadline = time.monotonic() + 180
        while True:
            status = base["cli"](desk, "status", scope=scope)
            job = next((row for row in status["jobs"] if row["id"] == task), None)
            if status["state"] == "idle" and (job is None or job["status"] in ("完成", "失败", "已中止")):
                try:
                    archive = base["cli"](desk, "results", taskId=task)
                except RuntimeError as error:
                    if "RESULT_NOT_ARCHIVED" not in str(error):
                        raise
                else:
                    break
            if time.monotonic() >= deadline:
                base["cli"](desk, "stop", scope=scope, taskId=task)
                raise TimeoutError("Queue deadline for " + phase)
            time.sleep(.4)
        run, = archive["runs"]
        if not run.get("textDetails"):
            raise ValueError("A matching build with per-text archives is required")
        items = compare["read_run"](task, run["runId"], desk)
        write_json(output / f"{phase}-items.json", items)
        write_json(output / f"{phase}-result.json", {"validation": validation, "receipt": receipt,
                                                   "accepted": accepted, "archive": archive})
        if [item["source"] for item in items] != [expected]:
            raise ValueError("Archived source differs from the selected sample")
        calls = [row for row in proxy.rows if row["phase"] == phase]
        if not calls:
            raise ValueError("No real upstream request was captured for " + phase)
        if phase == "context":
            check_background(calls[0]["forwardedRequest"]["messages"])
        return {"phase": phase, "runId": run["runId"], "itemsFile": f"{phase}-items.json",
                "passed": run["translated"], "failed": run["failed"],
                "initialInputHash": fingerprint({key: value for key, value in calls[0]["forwardedRequest"].items() if key != "model"})}
    finally:
        proxy.phase = None


def execute(args, plan):
    base = runpy.run_path(str(ROOT / "scripts/benchmark-hymt2-gpu.py"))
    compare = runpy.run_path(str(ROOT / "scripts/compare-text-archives.py"))
    quality = runpy.run_path(str(ROOT / "scripts/score-game-text-matrix.py"))
    globals_ = base["desktop_setup"].__globals__
    original_launch = globals_["launch"]
    summaries = []
    for arm in plan["arms"]:
        folder = args.out / arm["name"]
        folder.mkdir()
        server = desktop = control = None
        def setup_launch(command, cwd, log_path, env=None, desktop=False):
            if desktop:
                seed_project(cwd, arm["model"])
            return original_launch(command, cwd, log_path, env, desktop)
        globals_.update(MODEL_ID=arm["model"], launch=setup_launch)
        params = SimpleNamespace(desktop_source=args.desktop_source, frontend=args.frontend, port=args.port, debug_port=None)
        try:
            server = original_launch(arm["serverCommand"], args.server.parent, folder / "llama.log")
            base["await_ready"](args.port + 2, "/health", server)
            slots = json.loads(base["request"](args.port + 2, "GET", "/slots")[2])
            models = json.loads(base["request"](args.port + 2, "GET", "/v1/models")[2])["data"]
            if len(slots) != 1 or slots[0]["n_ctx"] != 8192 or arm["model"] not in [model["id"] for model in models]:
                raise ValueError("Server alias or slot configuration differs from the prepared plan")
            write_json(folder / "server-state.json", {"slots": slots, "models": models})
            with WireProxy(base, args.port, arm["model"], folder) as proxy:
                desk = folder / "desktop"
                desktop, control, game = base["desktop_setup"](params, desk)
                base["await_ready"](args.port, "/api/settings", desktop)
                deadline = time.monotonic() + 60
                scope = str(game) + ":text"
                while True:
                    try:
                        state = base["cli"](desk, "status")
                        if state.get("projectState") == "ready" and state.get("project", {}).get("scope") == scope:
                            break
                    except RuntimeError as error:
                        if not any(value in str(error) for value in ("APP_STARTING", "ENDPOINT_UNAVAILABLE", "APP_NOT_RUNNING")):
                            raise
                    if time.monotonic() >= deadline:
                        raise TimeoutError("Synthetic project did not become ready")
                    time.sleep(.4)
                results = [queue_job(base, compare, desk, scope, proxy, task, f"quality-{index:02}", source, folder)
                           for index, (task, source) in enumerate(zip(arm["qualityPlans"], SAMPLES), 1)]
                results.append(queue_job(base, compare, desk, scope, proxy, arm["contextPlan"], "context", CONTEXT_LINES[1], folder))
                summaries.append({"arm": arm["name"], "model": arm["model"], "results": results})
                write_json(args.out / "progress.json", summaries)
        finally:
            try:
                if desktop is not None:
                    if control is not None:
                        write_json(control, {"close": True})
                    try:
                        desktop.wait(timeout=8)
                    except subprocess.TimeoutExpired:
                        base["terminate"](desktop)
            finally:
                try:
                    if server is not None:
                        base["terminate"](server)
                finally:
                    globals_.update(launch=original_launch, MODEL_ID=base["MODEL_ID"])
    paired = []
    for left, right in zip(summaries[0]["results"], summaries[1]["results"]):
        if left["phase"] != right["phase"] or left["initialInputHash"] != right["initialInputHash"]:
            raise ValueError("Initial model-bound inputs differ across models. Inspect the preserved wire files.")
        paired.append({"phase": left["phase"], "identicalInitialInput": True, "models": [left, right]})
    dynamic = []
    for arm in summaries:
        items = json.loads((args.out / arm["arm"] / "quality-07-items.json").read_text(encoding="utf-8"))
        dynamic.append({"model": arm["model"], "item": items[0],
                        "dynamicPointAmount": quality["dynamic_point_amount"](SAMPLES[6], items[0].get("finalTranslation", ""))})
    write_json(args.out / "comparison.json", {"sampling": SAMPLING, "pairs": paired, "summaries": summaries,
                                             "scoringVersion": quality["SCORING_VERSION"], "dynamicQuantity": dynamic})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--prepare-only", action="store_true")
    action.add_argument("--execute", action="store_true")
    parser.add_argument("--models", type=Path, nargs=2, default=MODEL_PATHS)
    parser.add_argument("--server", type=Path, default=ROOT / "dist-portable/llama-review/runtime/llama-server.exe")
    parser.add_argument("--desktop-source", type=Path, default=ROOT / "dist-portable")
    parser.add_argument("--frontend", type=Path, default=ROOT / "frontend/dist")
    parser.add_argument("--port", type=int, default=18830)
    args = parser.parse_args()
    for key in ("out", "server", "desktop_source", "frontend"):
        setattr(args, key, getattr(args, key).resolve())
    args.models = [path.resolve() for path in args.models]
    for name in ("llmchat.exe", "llmchat-backend.exe", "llmchat-backend-x86_64-pc-windows-msvc.exe"):
        if not (args.desktop_source / name).is_file():
            parser.error("Missing portable program " + name)
    if not args.server.is_file() or not (args.frontend / "index.html").is_file():
        parser.error("Existing server and matching built frontend assets are required")
    if not 1024 <= args.port <= 65533:
        parser.error("--port must leave space for three consecutive loopback ports")
    plan = manifest(args)
    args.out.mkdir(parents=True, exist_ok=True)
    path = args.out / "plan.json"
    if args.prepare_only:
        if path.exists():
            raise FileExistsError(path)
        write_json(path, plan)
        print("Prepared 26 selected samples in sequential model arms. No processes started.")
        return
    if not path.is_file() or json.loads(path.read_text(encoding="utf-8")) != plan:
        raise ValueError("Execute the previously prepared plan with identical arguments")
    for port in range(args.port, args.port + 3):
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", port))
    execute(args, plan)


if __name__ == "__main__":
    main()
