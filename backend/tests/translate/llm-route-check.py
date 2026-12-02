"""Capture synthetic upstream requests through an existing backend's /api/translate route."""
import argparse
import json
import queue
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


SOURCE = r"\V[4]ポイントを獲得！"
BACKGROUND = "話者は案内人。場所は夕凪港。"
PROMPT = "保留控制符，只翻译当前正文。"
GLOSSARY = [{"src": "夕凪港", "dst": "夕岚港"}, {"src": "未使用", "dst": "unused"}]


def post(url, value):
    request = urllib.request.Request(url, json.dumps(value, ensure_ascii=False).encode(),
                                     {"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=10) as response:
        return json.load(response)


class Upstream(BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.requests.put({"path": self.path, "body": body})
        result = {"choices": [{"message": {"role": "assistant", "content": "已收到。"},
                               "finish_reason": "stop"}],
                  "usage": {"prompt_tokens": 12, "completion_tokens": 4, "total_tokens": 16}}
        data = json.dumps(result, ensure_ascii=False).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *_args):
        pass


def unused_port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def background_input(language):
    return ("译文要求：" + PROMPT + "\n\n〖背景信息〗\n下列背景仅用于理解原文：\n" + BACKGROUND +
            "\n\n\nGlossary (use these translations consistently):\n- 夕凪港 => 夕岚港\n" +
            "\n请结合背景信息将以下文本翻译为" + language + "，仅输出译文。\n〖待翻译文本〗\n" + SOURCE)


def check_routes(backend_url, upstream, expect_original):
    cases = []
    aliases = ["hf.co/tencent/Hy-MT3-1.8B-GGUF:Q4_K_M", "Hy-MT3-7B-Q8_0.gguf",
               "llama-local-hf.co_2ftencent_2fHy-MT3-1.8B-GGUF_3aQ4_5fK_5fM",
               "hf.co/tencent/Hy-MT2-7B-GGUF:Q4_K_M"]
    requests = [(model, "unity", "zh-CN", [{"source": BACKGROUND}], "background") for model in aliases]
    requests += [(aliases[0], "unity", target, [{"source": BACKGROUND}], "background")
                 for target in ("zh-TW", "en")]
    requests += [(aliases[0], "unity", "zh-CN", [], "plain"),
                 (aliases[0], "literature", "zh-CN", [{"source": BACKGROUND}], "plain"),
                 (aliases[0], "unity", "zh-CN", [{"source": "旅人", "translation": "旅者"}], "history"),
                 ("generic-model", "unity", "zh-CN", [{"source": BACKGROUND}], "generic")]
    languages = {"zh-CN": "简体中文", "zh-TW": "繁体中文", "en": "英语"}
    for model, feature, target, context, kind in requests:
        body = {"provider": "llm", "text": SOURCE, "source": "ja", "target": target,
                "model": model, "apiUrl": f"http://127.0.0.1:{upstream.server_port}/v1/chat/completions",
                "apiKey": "", "localModel": True, "feature": feature, "prompt": PROMPT,
                "glossary": GLOSSARY, "context": context, "maxOutputTokens": 256}
        result = post(backend_url + "/api/translate", body)
        assert result.get("ok") and result.get("translation") == "已收到。", result
        captured = upstream.requests.get(timeout=2)
        assert captured["path"] == "/v1/chat/completions", captured
        payload = captured["body"]
        assert payload["model"] == model and payload["max_tokens"] == 256, payload
        messages = payload["messages"]
        original_loss = expect_original and "hy-mt3" in model.lower() and kind == "background"
        if kind == "background" and not original_loss:
            assert messages == [{"role": "user", "content": background_input(languages[target])}], messages
        elif kind == "generic":
            assert [message["role"] for message in messages] == ["system", "user"], messages
            assert json.loads(messages[-1]["content"]) == {"text": SOURCE, "reference_context": [BACKGROUND]}
        else:
            roles = ["system", "user", "assistant", "user"] if kind == "history" else ["system", "user"]
            assert [message["role"] for message in messages] == roles, messages
            assert messages[-1]["content"] == SOURCE, messages
            if kind == "history":
                assert messages[1:3] == [{"role": "user", "content": "旅人"}, {"role": "assistant", "content": "旅者"}]
            if original_loss:
                assert BACKGROUND not in messages[-1]["content"]
        cases.append({"model": model, "feature": feature, "target": target, "kind": kind,
                      "originalBackgroundLoss": original_loss, "upstreamRequest": captured})
    return cases


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--backend", type=Path, required=True, help="Existing backend executable, never built here")
    parser.add_argument("--output", type=Path, required=True, help="New directory for isolated data and captured requests")
    parser.add_argument("--expect-original", action="store_true", help="Confirm the original Hy-MT3 background loss")
    args = parser.parse_args()
    executable = args.backend.resolve(strict=True)
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=False)
    app = output / "app"
    app.mkdir()
    active = {key: str(app / key) for key in ("data", "projects", "ocr", "unity", "temp", "webview")}
    Path(active["data"]).mkdir()
    (app / "storage-paths.json").write_text(json.dumps({"active": active}), encoding="utf-8")
    port = unused_port()
    (Path(active["data"]) / "config.ini").write_text(f"[General]\nport={port}\nproxyMode=direct\n", encoding="utf-8")
    upstream = ThreadingHTTPServer(("127.0.0.1", 0), Upstream)
    upstream.requests = queue.Queue()
    thread = threading.Thread(target=upstream.serve_forever, daemon=True)
    thread.start()
    process = None
    try:
        with (output / "backend.log").open("wb") as log:
            process = subprocess.Popen([str(executable), str(app)], stdout=log, stderr=log,
                                       creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            deadline = time.monotonic() + 15
            while True:
                if process.poll() is not None:
                    raise RuntimeError("Backend exited. See " + str(output / "backend.log"))
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=.2):
                        break
                except OSError:
                    if time.monotonic() >= deadline:
                        raise TimeoutError("Backend did not open its isolated port")
                    time.sleep(.05)
            cases = check_routes(f"http://127.0.0.1:{port}", upstream, args.expect_original)
            report = {"backend": str(executable), "mode": "original-reproduction" if args.expect_original else "fixed-regression",
                      "cases": cases, "modelCalls": 0}
            (output / "requests.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            print(f"PASS {len(cases)} real translation routes ({report['mode']}) with synthetic upstream responses")
    finally:
        if process and process.poll() is None:
            process.terminate()
            process.wait(timeout=10)
        upstream.shutdown()
        upstream.server_close()
        thread.join(timeout=2)


if __name__ == "__main__":
    main()
