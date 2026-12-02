"""Run Hy-MT2 through the Windows desktop test queue using existing build assets.

Requires Python with psutil, PowerShell 7 and NVIDIA SMI. From the repository:
    python -X utf8 -B scripts/benchmark-hymt2-gpu.py --out tmp/hymt2-gpu-run

For a small check of one configuration with the cohorts swapped and a fresh
server for each repeat:
    python -X utf8 -B scripts/benchmark-hymt2-gpu.py --out tmp/hymt2-ba --profiles s2-c2-f16 --short-only --sample-order ba --repeats 2
"""

import argparse
import contextlib
import ctypes
from ctypes import wintypes
import http.client
import json
import math
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from itertools import product
from uuid import uuid4

import psutil


REPO = Path(__file__).resolve().parent.parent
MODEL_ID = "llama-local-hy-mt2-7b-q4-benchmark"
DEFAULT_MODEL = Path(r"E:\Ollama\models\blobs\sha256-9f96256500f3fc1ab4d64336b58f52a949a95ad7516b0c229476eef782f9f77b")
FLAGS = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
PROFILES = {
    "s1-c1-f16": (1, 1, "f16", "none"),
    "s2-c2-f16": (2, 2, "f16", "none"),
    "s1-c2-f16": (1, 2, "f16", "none"),
    "s2-c1-f16": (2, 1, "f16", "none"),
    "s2-c2-q8": (2, 2, "q8_0", "none"),
    "s2-c2-ngram": (2, 2, "f16", "ngram-simple"),
}
SHORT_PAIRS = [
    ("北門の見張りが交代しました。", "古い時計が真夜中に止まった。"),
    ("包みを開けずに受付へ届けてください。", "忘れ物があれば係員に知らせてください。"),
    ("石段の途中で小さな鈴を拾いました。", "倉庫の奥には空の樽が並んでいました。"),
    ("橋が直るまで向こう岸へは渡れません。", "日が暮れると中庭には入れなくなります。"),
    ("宿へ戻ったら主人に何と伝えますか？", "薬草を使う前にどこで水を汲みますか？"),
    ("看板の裏に書かれた文字を読んでみよう。", "机の引き出しに古い手紙をしまっておこう。"),
    ("銀の指輪をなくした場所が思い出せない。", "市場への近道をまだ誰にも教えていない。"),
    ("書類に名前を書き終えてから部屋を出た。", "焚き火のそばで料理が冷めるのを待った。"),
    ("割れやすい皿は箱の一番上に載せてください。", "重い荷車を動かすときは二人で押してください。"),
    ("店主は昨日の夕方に村を出発しました。", "祭りは雨のため来週に延期されました。"),
    ("風が弱まるまで木陰で休みましょう。", "暗くなる前に街道の分かれ道を目指そう。"),
    ("合図が聞こえたら全員で広場へ集まってください。", "扉を開けるには奥の台座に紋章を置いてください。"),
]
# Keep the numbered templates for the existing short/long interference control.
MIXED_CONTROL = [
    "北門で荷物を受け取ってください。", "赤い鍵を開けずに受付に届けてください。", "青い箱の隣に水筒を置きました。",
    "橋を渡る前に地図を確認してください。", "宿屋が閉まる前に戻ってきてください。", "階段を上がった先の扉は開けないでください。",
    "なくした銀の指輪を探しています。", "書類に名前を書いてから部屋を出ました。", "古い道具を壊さないように運んでください。",
    "店主は昨日の夜に村を出発しました。", "雨が降る前に小屋へ戻りましょう。", "暗くなる前に全員で広場へ集まってください。",
]
LONG = (
    "夜明け前、旅人は漁師から港の見取り図を受け取った。岬の向こうには小さな集落があるが、満潮の間は砂浜の道が水に沈むという。"
    "旅人は出発を急がず、地図に書かれた古い石橋を確認した。橋の下に二つの目印が見えたら、左の斜面を上る約束だった。"
    "市場で買った薬草は白い布で包み、井戸端で待つ配達人に渡す。途中で黒い鳥に出会っても追いかけず、鐘が二回鳴るまで家の外には出ない。"
    "配達人は荷物を受け取ったあと、すぐに北へ向かうことになっている。もし約束の時刻を過ぎた場合は、袋を開けず宿の主人に預ける。"
    "午後になると風向きが変わり、小舟の帆が音を立て始めた。漁師は港へ戻る道をもう一度説明し、壊れた柵には近寄らないよう注意した。"
    "遠くから聞こえる笛の音は合図ではない。山道の入り口にある木札を確かめ、そこに赤い印がなければ最初の広場まで引き返す。"
    "やがて雲が低く垂れ、集落の屋根の色が見えなくなった。旅人は急がず石段の上で灯りをともし、次の目印が見えるまで待つことにした。"
    "家に残った子どもたちには食料を渡し、井戸の水を沸かしてから飲むよう伝えた。明日もう一度集まって、橋の修理に必要な道具を分け合う。"
)


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def percentile(values, percent):
    return round(sorted(values)[math.ceil(len(values) * percent) - 1], 2) if values else None


def gpu_memory():
    result = subprocess.check_output(
        ["nvidia-smi", "--id=0", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
        creationflags=FLAGS, timeout=4, text=True)
    return int(result.strip())


def optional_gpu_reading(value, convert):
    try:
        return convert(value)
    except ValueError:
        return None


def gpu_state():
    fields = ("memory.used,utilization.gpu,utilization.memory,power.draw,temperature.gpu,"
              "clocks.current.sm,clocks.current.memory")
    output = subprocess.check_output(["nvidia-smi", "--id=0", f"--query-gpu={fields}", "--format=csv,noheader,nounits"],
        creationflags=FLAGS, timeout=4, text=True)
    used, utilization, bandwidth, power, temperature, sm_clock, memory_clock = output.strip().split(",")
    output = subprocess.check_output(["nvidia-smi", "--id=0", "--query-compute-apps=pid,used_gpu_memory",
        "--format=csv,noheader,nounits"], creationflags=FLAGS, timeout=4, text=True)
    processes = {}
    for pid, memory in re.findall(r"(?m)^(\d+),\s*(.*)$", output):
        processes[int(pid)] = int(memory) if memory.isdecimal() else None
    return {"vramMiB": int(used), "gpuPercent": int(utilization), "memoryControllerPercent": int(bandwidth),
            "powerDrawW": optional_gpu_reading(power, float), "gpuTempC": optional_gpu_reading(temperature, int),
            "smClockMHz": optional_gpu_reading(sm_clock, int), "memoryClockMHz": optional_gpu_reading(memory_clock, int),
            "computePids": processes}


class PdhCounterValue(ctypes.Structure):
    _fields_ = [("status", wintypes.DWORD), ("value", ctypes.c_double)]


class PdhCounterItem(ctypes.Structure):
    _fields_ = [("name", wintypes.LPWSTR), ("counter", PdhCounterValue)]


class GpuProcessCounters:
    """Windows Performance Data Helper counters for per-process WDDM telemetry."""

    def __init__(self):
        self.pdh = ctypes.WinDLL("pdh")
        self.query = wintypes.HANDLE()
        self.engine, self.memory = counters = [wintypes.HANDLE(), wintypes.HANDLE()]
        self.check(self.pdh.PdhOpenQueryW(None, 0, ctypes.byref(self.query)))
        for counter, path in zip(counters, (r"\GPU Engine(*)\Utilization Percentage",
                                           r"\GPU Process Memory(*)\Dedicated Usage")):
            self.check(self.pdh.PdhAddEnglishCounterW(self.query, path, 0, ctypes.byref(counter)))
        self.check(self.pdh.PdhCollectQueryData(self.query))

    @staticmethod
    def check(code):
        if code:
            raise OSError(f"Windows GPU performance counters returned 0x{code & 0xffffffff:08x}")

    def array(self, counter):
        size, count = wintypes.DWORD(), wintypes.DWORD()
        read = self.pdh.PdhGetFormattedCounterArrayW
        code = read(counter, 0x200, ctypes.byref(size), ctypes.byref(count), None)  # PDH_FMT_DOUBLE
        if code & 0xffffffff != 0x800007D2:  # PDH_MORE_DATA
            self.check(code)
            return []
        buffer = ctypes.create_string_buffer(size.value)
        self.check(read(counter, 0x200, ctypes.byref(size), ctypes.byref(count), buffer))
        items = ctypes.cast(buffer, ctypes.POINTER(PdhCounterItem))
        return [(items[index].name, items[index].counter.value) for index in range(count.value)
                if items[index].counter.status in (0, 1)]

    def collect(self):
        self.check(self.pdh.PdhCollectQueryData(self.query))
        rows = {}
        for name, value in self.array(self.memory):
            if (match := re.match(r"pid_(\d+)_", name)) and value > 0:
                row = rows.setdefault(int(match[1]), {"dedicatedMiB": 0, "engines": {}})
                row["dedicatedMiB"] += round(value / 1048576, 2)
        for name, value in self.array(self.engine):
            if (match := re.match(r"pid_(\d+)_.*_engtype_(.+)", name, re.I)) and value >= .1:
                row = rows.setdefault(int(match[1]), {"dedicatedMiB": 0, "engines": {}})
                engine = match[2].lower()
                row["engines"][engine] = max(row["engines"].get(engine, 0), round(value, 2))
        return rows

    def close(self):
        self.pdh.PdhCloseQuery(self.query)


class HostMeter:
    BUILD = re.compile(r"^(cargo|rustc|cmake|ninja|msbuild|link|cl|clang|vbc|csc)(?:\.exe)?$", re.I)
    MODEL = re.compile(r"llama|ollama|python|jasna|copilot|comfy|ocr|torch", re.I)

    def __init__(self):
        self.owner = psutil.Process()
        self.wddm = GpuProcessCounters()
        self.previous = self.counters()
        psutil.cpu_percent()

    @staticmethod
    def counters():
        processes = {}
        for proc in psutil.process_iter(["name", "create_time", "cpu_times", "io_counters"]):
            info = proc.info
            times = info["cpu_times"]
            if times:
                io = info["io_counters"]
                processes[(proc.pid, info["create_time"])] = (info["name"], times.user + times.system,
                    (io.read_bytes + io.write_bytes) if io else 0)
        disk = psutil.disk_io_counters()
        return time.monotonic(), disk.read_bytes, disk.write_bytes, processes

    def sample(self):
        stamp, reads, writes, processes = self.counters()
        old_stamp, old_reads, old_writes, previous = self.previous
        seconds = max(stamp - old_stamp, .01)
        self.previous = stamp, reads, writes, processes
        owned = {self.owner.pid, *(proc.pid for proc in self.owner.children(recursive=True))}
        cpu = psutil.cpu_percent()
        gpu = gpu_state()
        wddm = self.wddm.collect()
        rows = []
        flags = []
        for key, (name, total_cpu, total_io) in processes.items():
            pid, _ = key
            if not pid or pid in owned:
                continue
            _, before_cpu, before_io = previous.get(key, (name, total_cpu, total_io))
            cpu_cores = round(max(0, total_cpu - before_cpu) / seconds, 2)
            io_mib = round(max(0, total_io - before_io) / seconds / 1048576, 2)
            build, model = self.BUILD.search(name), self.MODEL.search(name)
            memory = gpu["computePids"].get(pid)
            gpu_process = wddm.get(pid)
            engines = (gpu_process or {}).get("engines", {})
            gpu_compute = max((value for engine, value in engines.items()
                               if engine == "3d" or engine.startswith(("compute", "cuda"))), default=0)
            if cpu_cores >= .15 or io_mib >= 5 or build or model or gpu_process:
                rows.append({"pid": pid, "name": name, "cpuCores": cpu_cores, "processIoMiBps": io_mib,
                             "gpuComputeListed": pid in gpu["computePids"], "gpuMemoryMiB": memory,
                             "buildTool": bool(build), "possibleModel": bool(model), "windowsGpu": gpu_process})
            if build and (cpu_cores >= .15 or io_mib >= 5):
                flags.append(f"active build process {name} PID {pid}")
            if model and cpu_cores >= .35 and (pid in gpu["computePids"] or cpu_cores >= 1):
                flags.append(f"active external model or Python workload {name} PID {pid}")
            if gpu_compute >= (5 if model else 25):
                flags.append(f"active external GPU process {name} PID {pid}")
        disk_read = round(max(0, reads - old_reads) / seconds / 1048576, 1)
        disk_write = round(max(0, writes - old_writes) / seconds / 1048576, 1)
        if cpu >= 65:
            flags.append("host CPU at least 65%")
        if disk_read + disk_write >= 100 and any(row["processIoMiBps"] >= 30 for row in rows):
            flags.append("host disk at least 100 MiB/s with active external process I/O")
        return {"at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "monotonic": stamp, "cpuPercent": cpu,
                "diskReadMiBps": disk_read, "diskWriteMiBps": disk_write, **gpu,
                "windowsGpuByPid": wddm,
                "externalProcesses": sorted(rows, key=lambda row: -row["cpuCores"]), "flags": flags}


def host_survey(host, duration):
    result = []
    until = time.monotonic() + duration
    try:
        while time.monotonic() < until:
            time.sleep(2)
            result.append(host.sample())
        return result
    finally:
        host.wddm.close()


def request(port, method, endpoint, contents=None, headers=None, timeout=4):
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
    try:
        connection.request(method, endpoint, contents, headers or {})
        response = connection.getresponse()
        return response.status, response.getheader("Content-Type", "application/json"), response.read()
    finally:
        connection.close()


def await_ready(port, endpoint, process):
    until = time.monotonic() + 100
    while time.monotonic() < until:
        if process.poll() is not None:
            raise RuntimeError(f"Process {process.pid} exited with {process.returncode} before {endpoint} was ready")
        try:
            code, _, data = request(port, "GET", endpoint)
            if code == 200:
                return json.loads(data)
        except OSError:
            pass
        time.sleep(.35)
    raise TimeoutError(f"127.0.0.1:{port}{endpoint} did not become ready")


def launch(command, cwd, log_path, env=None, desktop=False):
    with log_path.open("wb") as log:
        return subprocess.Popen(command, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                                stdout=log, stderr=subprocess.STDOUT, creationflags=0 if desktop else FLAGS)


def terminate(process):
    if process.poll() is None:
        process.terminate()
    return process.wait(timeout=15)


def desktop_setup(args, desk):
    desk.mkdir()
    for name in ("llmchat.exe", "llmchat-backend.exe", "llmchat-backend-x86_64-pc-windows-msvc.exe"):
        shutil.copy2(args.desktop_source / name, desk / name)
    paths = {key: str(desk / key) for key in ("data", "projects", "ocr", "unity", "temp", "webview")}
    for key in ("data", "local", "roaming"):
        (desk / key).mkdir()
    write_json(desk / "storage-paths.json", {"active": paths})
    model_endpoint = f"http://127.0.0.1:{args.port + 1}/v1/chat/completions"
    (desk / "data/config.ini").write_text(
        f"[General]\nport={args.port}\napiUrl={model_endpoint}\napiKey=\nmodel={MODEL_ID}\n"
        "translateProvider=llm\ntranslateSource=ja\ntranslateTarget=zh-CN\nproxyMode=direct\n", encoding="utf-8")
    game = desk / "rpg-mz"
    (game / "js").mkdir(parents=True)
    (game / "data").mkdir()
    (game / "js/rmmz_core.js").write_text("// Synthetic fixture for engine detection", encoding="utf-8")
    (game / "Game.exe").write_text("Synthetic marker. Do not execute.", encoding="utf-8")
    write_json(game / "data/System.json", {"gameTitle": "星見の旅", "currencyUnit": "金貨", "hasEncryptedImages": False})
    write_json(game / "data/Items.json", [None, {"id": 1, "name": "回復薬", "description": "体力を30回復する。"}])
    preview = desk / "preview"
    version = preview / "versions/benchmark"
    shutil.copytree(args.frontend / "assets", version / "assets")
    (preview / "active-version").write_text("benchmark", encoding="utf-8")
    index = (args.frontend / "index.html").read_text(encoding="utf-8")
    (version / "index.html").write_text(index.replace('<script type="module"',
        '<script src="./bootstrap.js"></script><script type="module"', 1), encoding="utf-8")
    config = {
        "llmchat-main-view": {"page": "unity"},
        "llmchat-game-workspace": {"view": "detail", "mode": "offline",
            "game": {"gameDir": str(game), "engine": "RPG Maker MZ", "name": "GPU 基准工程"}},
        "llmchat-model-profiles": {MODEL_ID: {"apiUrl": model_endpoint, "apiKey": "", "runtime": "llama.cpp"}},
    }
    bootstrap = """
const nativeFetch = window.fetch.bind(window);
window.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href);
  if (url.hostname === '127.0.0.1' && url.port === '17800') {
    url.port = BACKEND_PORT;
    input = input instanceof Request ? new Request(url, input) : url;
  }
  return nativeFetch(input, init);
};
for (const [key, value] of Object.entries(BOOT_CONFIG)) localStorage.setItem(key, JSON.stringify(value));
setInterval(async () => {
  try {
    const control = await nativeFetch('./controls.json?t=' + Date.now()).then(r => r.json());
    if (control.close) await window.__TAURI_INTERNALS__.invoke('finish_app_close');
  } catch {}
}, 500);
""".replace("BACKEND_PORT", json.dumps(str(args.port))).replace("BOOT_CONFIG", json.dumps(config))
    (version / "bootstrap.js").write_text(bootstrap, encoding="utf-8")
    control = version / "controls.json"
    write_json(control, {})
    env = {**os.environ, "LLMCHAT_FRONTEND_PREVIEW": str(preview),
           "LOCALAPPDATA": str(desk / "local"), "APPDATA": str(desk / "roaming")}
    if args.debug_port:
        env["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = (
            f"--remote-debugging-address=127.0.0.1 --remote-debugging-port={args.debug_port}")
    return launch([str(desk / "llmchat.exe")], desk, desk / "launcher.log", env, desktop=True), control, game


def cli(desk, operation, **args):
    payload = json.dumps({"version": 1, "requestId": str(uuid4()), "operation": operation, **args}, ensure_ascii=False)
    output = subprocess.run(["pwsh.exe", "-NoProfile", "-NonInteractive", "-Command",
        "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); "
        "& $env:BENCH_QUEUE_CLI -ApplicationDirectory $env:BENCH_QUEUE_APP -RequestJson $env:BENCH_QUEUE_REQUEST; exit $LASTEXITCODE"],
        env={**os.environ, "BENCH_QUEUE_CLI": str(REPO / "scripts/test-queue.ps1"),
             "BENCH_QUEUE_APP": str(desk), "BENCH_QUEUE_REQUEST": payload},
        capture_output=True, timeout=48, creationflags=FLAGS, text=True, encoding="utf-8")
    if not output.stdout.strip():
        raise RuntimeError(f"{operation}: {output.stderr.strip()}")
    result = json.loads(output.stdout)
    if not result["ok"]:
        raise RuntimeError(f"{operation}: {result['error']}")
    return result["data"]


class Meter:
    def __init__(self, proxy_port, upstream_port):
        self.upstream = upstream_port
        self.label = None
        self.samples = []
        self.events = []
        self.stop = threading.Event()
        self.host = HostMeter()
        self.host_samples = []

        class Proxy(BaseHTTPRequestHandler):
            def do_GET(handler):
                handler.exchange()

            def do_POST(handler):
                handler.exchange()

            def exchange(handler):
                body = handler.rfile.read(int(handler.headers.get("Content-Length", 0)))
                event = None
                if handler.path == "/v1/chat/completions" and handler.command == "POST":
                    params = json.loads(body)
                    messages = params.get("messages", [])
                    user = "\n".join(message["content"] for message in messages if message["role"] == "user")
                    event = {"phase": self.label, "started": time.monotonic(), "userChars": len(user),
                        "sampleCode": (re.search(r"受付番号([0-9]+)", user) or [None, None])[1],
                        "stream": bool(params.get("stream"))}
                    if params.get("model") != MODEL_ID or event["stream"] or not self.label:
                        handler.send_error(400, "Benchmark expects the configured model and an active non-streaming queue phase")
                        return
                try:
                    status, mime, response = request(self.upstream, handler.command, handler.path, body or None,
                        {"Content-Type": handler.headers.get("Content-Type", "application/json")}, timeout=160)
                    if event is not None:
                        value = json.loads(response)
                        choices = value.get("choices", [])
                        event.update(status=status, usage=value.get("usage", {}), timings=value.get("timings", {}),
                                     finish=choices[0].get("finish_reason") if choices else None)
                except (OSError, http.client.HTTPException) as error:
                    status, mime, response = 502, "application/json", json.dumps({"error": str(error)}).encode()
                    if event is not None:
                        event.update(status=status, error=str(error))
                finally:
                    if event is not None:
                        event["ended"] = time.monotonic()
                        event["ms"] = round((event["ended"] - event["started"]) * 1000, 2)
                        self.events.append(event)
                handler.send_response(status)
                handler.send_header("Content-Type", mime)
                handler.send_header("Content-Length", str(len(response)))
                handler.end_headers()
                with contextlib.suppress(BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    handler.wfile.write(response)

            def log_message(self, *_):
                pass

        self.proxy = ThreadingHTTPServer(("127.0.0.1", proxy_port), Proxy)
        threading.Thread(target=self.proxy.serve_forever, daemon=True).start()
        self.sampler = threading.Thread(target=self.sample, daemon=True)
        self.sampler.start()
        self.host_sampler = threading.Thread(target=self.sample_host, daemon=True)
        self.host_sampler.start()

    def sample_host(self):
        psutil.cpu_percent()
        while not self.stop.wait(2):
            label = self.label
            try:
                self.host_samples.append({"phase": label, **self.host.sample()})
            except (OSError, subprocess.SubprocessError) as error:
                self.host_samples.append({"phase": label, "error": str(error), "flags": ["host telemetry unavailable"]})

    def sample(self):
        while not self.stop.is_set():
            label = self.label
            if label is None:
                self.stop.wait(.15)
                continue
            slot_count = busy = memory = None
            try:
                status, _, body = request(self.upstream, "GET", "/slots", timeout=1)
                if status == 200:
                    slots = json.loads(body)
                    slot_count = len(slots)
                    busy = sum(item["is_processing"] for item in slots)
            except (OSError, http.client.HTTPException):
                pass
            try:
                memory = gpu_memory()
            except (OSError, subprocess.SubprocessError):
                pass
            self.samples.append({"phase": label, "at": time.monotonic(), "slots": slot_count, "busy": busy, "vramMiB": memory})
            self.stop.wait(.3)

    def close(self):
        self.stop.set()
        self.proxy.shutdown()
        self.proxy.server_close()
        self.sampler.join(timeout=6)
        self.host_sampler.join(timeout=10)
        self.host.wddm.close()


def llama_metrics(port):
    keys = ("prompt_tokens_total", "prompt_tokens_cached_total", "tokens_predicted_total",
            "spec_decode_num_draft_tokens_total", "spec_decode_num_accepted_tokens_total", "spec_decode_num_drafts_total")
    _, _, response = request(port, "GET", "/metrics")
    return {key: int(float(match[1])) for key in keys
            if (match := re.search(rf"^llamacpp:{key} ([\d.eE+\-]+)$", response.decode(), re.M))}


def slot_usage(log_path, offset):
    with log_path.open("rb") as log:
        log.seek(offset)
        data = log.read().decode("utf-8", "replace")
    active, used = set(), set()
    peak = 0
    for kind, slot in re.findall(r"\b(launch_slot_|release): id\s+(\d+)\s+\| task \d+ \|", data):
        if kind == "launch_slot_":
            used.add(int(slot))
            active.add(slot)
            peak = max(peak, len(active))
        else:
            active.discard(slot)
    return sorted(used), peak


def text_phases(order, count, include_mixed):
    pairs = SHORT_PAIRS[:count]
    cohorts = {"a": [a for a, _ in pairs], "b": [b for _, b in pairs]}
    cold, warm = order
    phases = [("cold", cold, cohorts[cold]), ("warm-new", warm, cohorts[warm]),
              ("warm-repeat", warm, cohorts[warm])]
    if include_mixed:
        control = [f"受付番号{50 + i}番。{text}" for i, text in enumerate(MIXED_CONTROL[:count])]
        mixed = [f"受付番号{70 + i}番。{text}" for i, text in enumerate(MIXED_CONTROL[:count])]
        mixed[0] += LONG
        phases.extend([("short-control", "numbered-template", control), ("long-mixed", "numbered-template", mixed)])
    return phases


def prompt_cache_stats(counters):
    evaluated = counters.get("prompt_tokens_total")
    cached = counters.get("prompt_tokens_cached_total")
    total = evaluated + cached if evaluated is not None and cached is not None else None
    return total, round(100 * cached / total, 2) if total else None


def phase_comparisons(phases):
    metrics = ("sourceChars", "promptTokens", "queueSeconds", "passedPerSec", "generatedTokensPerSec", "p95Ms")
    comparisons = []
    for start, end in (("cold", "warm-new"), ("warm-new", "warm-repeat")):
        if start not in phases or end not in phases:
            continue
        before, after = phases[start], phases[end]
        change = {metric: round(100 * (after[metric] - before[metric]) / before[metric], 2)
                  for metric in metrics if before[metric] and after[metric] is not None}
        before_cache, after_cache = before["cachedPromptSharePct"], after["cachedPromptSharePct"]
        comparisons.append({"from": start, "to": end, "relativeChangePct": change,
                            "cachedPromptShareDeltaPp": round(after_cache - before_cache, 2)
                            if before_cache is not None and after_cache is not None else None})
    return comparisons


def queue_phase(args, desk, scope, meter, folder, phase, sample_set, samples, lanes):
    label = f"{folder.name} / {phase}"
    plan = {"kind": "llmchat-text-test-plan", "version": 1, "samples": samples,
        "tasks": [{"name": label, "model": MODEL_ID, "lanes": lanes, "rounds": 1, "ollama": False}]}
    write_json(folder / f"{phase}-plan.json", plan)
    validation = cli(desk, "validate", scope=scope, plan=json.dumps(plan, ensure_ascii=False))
    receipt = cli(desk, "import", scope=scope, plan=json.dumps(plan, ensure_ascii=False))
    task, = receipt["taskIds"]
    log_path = folder / "llama.log"
    offset = log_path.stat().st_size
    before = llama_metrics(args.port + 2)
    meter.label = label
    try:
        accepted = cli(desk, "start", scope=scope, taskId=task)
        if not accepted.get("accepted"):
            raise RuntimeError(f"Queue refused {label}: {accepted}")
        until = time.monotonic() + 195
        while time.monotonic() < until:
            queue = cli(desk, "status", scope=scope)
            job = next((item for item in queue["jobs"] if item["id"] == task), None)
            # The desktop removes successful jobs when their result window is closed.
            if queue["state"] == "idle" and (job is None or job["status"] in {"完成", "失败", "已中止"}):
                try:
                    archive = cli(desk, "results", taskId=task)
                    break
                except RuntimeError as error:
                    if "RESULT_NOT_ARCHIVED" not in str(error):
                        raise
            time.sleep(.6)
        else:
            cli(desk, "stop", scope=scope, taskId=task)
            raise TimeoutError(f"Queue did not finish {label}")
    finally:
        meter.label = None
    observations = [sample for sample in meter.samples if sample["phase"] == label]
    calls = sorted((event for event in meter.events if event["phase"] == label), key=lambda event: event["started"])
    host = [sample for sample in meter.host_samples if sample["phase"] == label]
    contention = sorted({flag for sample in host for flag in sample["flags"]})
    used_slots, peak_slots = slot_usage(log_path, offset)
    all_long = [call for call in calls if call["userChars"] >= 250]
    short_overlap = sum(any(call["started"] < long["ended"] and long["started"] < call["ended"] for long in all_long)
                        for call in calls if call["userChars"] < 250)
    run, = archive["runs"]
    sec = run["performance"]["elapsedMs"] / 1000
    after = llama_metrics(args.port + 2)
    counters = {key: value - before[key] for key, value in after.items() if key in before}
    prompt_tokens, cache_share = prompt_cache_stats(counters)
    results = {
        "validation": validation, "receipt": receipt, "accepted": accepted, "queueJob": job, "archive": archive,
        "sampleSet": sample_set, "sourceChars": sum(map(len, samples)), "promptTokens": prompt_tokens,
        "cachedPromptSharePct": cache_share,
        "expected": run["selected"], "passed": run["translated"], "failed": run["failed"], "queueSeconds": round(sec, 3),
        "passedPerSec": round(run["translated"] / sec, 3) if sec else None,
        "generatedTokens": sum(call.get("usage", {}).get("completion_tokens", 0) for call in calls),
        "calls": len(calls), "http2xx": sum(200 <= call.get("status", 0) < 300 for call in calls),
        "p95Ms": percentile([call["ms"] for call in calls], .95),
        "shortP95Ms": percentile([call["ms"] for call in calls if call["userChars"] < 250], .95),
        "shortCallsOverlappingLongAtProxy": short_overlap,
        "peakVramMiB": max((s["vramMiB"] for s in observations if s["vramMiB"] is not None), default=None),
        "observedSlots": sorted({s["slots"] for s in observations if s["slots"] is not None}),
        "usedSlotIds": used_slots, "maxActiveSlotsFromLog": peak_slots,
        "maxActiveSlots": max((s["busy"] for s in observations if s["busy"] is not None), default=None),
        "serviceCounters": counters,
        "contention": contention, "requests": calls, "deviceSamples": observations, "hostSamples": host,
    }
    results["generatedTokensPerSec"] = round(results["generatedTokens"] / sec, 3) if sec else None
    write_json(folder / f"{phase}-result.json", results)
    print(f"{label}: {results['passed']}/{results['expected']} passed in {sec:.2f}s, "
          f"p95 {results['p95Ms']} ms, slots {peak_slots}/{results['observedSlots']}, "
          f"contention {'; '.join(contention) or 'none detected'}", flush=True)
    return {key: value for key, value in results.items() if key not in
            {"archive", "queueJob", "requests", "deviceSamples", "hostSamples", "validation", "receipt"}}


def run(args):
    ports = list(range(args.port, args.port + 3)) + ([args.debug_port] if args.debug_port else [])
    if len(ports) != len(set(ports)):
        raise ValueError("The optional debug port must differ from the three benchmark ports")
    for port in ports:
        with socket.socket() as listener:
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            listener.bind(("127.0.0.1", port))
    args.out.mkdir(parents=True)
    desk = args.out / "desktop"
    meter = desktop = controls = None
    report = {"weight": str(args.model), "weightBytes": args.model.stat().st_size,
              "server": str(args.server), "backendPort": args.port, "proxyPort": args.port + 1,
              "llamaPort": args.port + 2, "contextPerSlot": 8192, "profiles": {}, "release": {},
              "shortFixture": "independent-paired-bodies", "sampleOrder": args.sample_order,
              "repeats": args.repeats, "shortOnly": args.short_only,
              "runStarted": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
    try:
        report["baselineVramMiB"] = gpu_memory()
        report["preflight"] = host_survey(HostMeter(), args.preflight_seconds)
        write_json(args.out / "summary.json", report)
        if any(row["flags"] for row in report["preflight"]):
            raise RuntimeError("External CPU, disk or model activity detected in preflight; no benchmark load started")
        meter = Meter(args.port + 1, args.port + 2)
        desktop, controls, game = desktop_setup(args, desk)
        settings = await_ready(args.port, "/api/settings", desktop)
        if settings.get("apiKey") or f":{args.port + 1}/" not in settings.get("apiUrl", ""):
            raise RuntimeError("Isolated backend did not load the loopback-only benchmark model")
        until = time.monotonic() + 55
        while time.monotonic() < until:
            try:
                status = cli(desk, "status")
                scope = (status.get("project") or {}).get("scope", "")
                if scope == str(game) + ":text" and status.get("projectState") == "ready":
                    break
            except RuntimeError as error:
                if "APP_STARTING" not in str(error) and "ENDPOINT_UNAVAILABLE" not in str(error):
                    raise
            time.sleep(.7)
        else:
            raise TimeoutError("The isolated desktop queue did not select its synthetic text project")
        for name, repetition in product(args.profiles, range(1, args.repeats + 1)):
            slots, lanes, kv, spec = PROFILES[name]
            run_name = f"{name}-r{repetition:02}" if args.repeats > 1 else name
            folder = args.out / run_name
            folder.mkdir()
            command = [str(args.server), "-m", str(args.model), "--host", "127.0.0.1", "--port", str(args.port + 2),
                       "--alias", MODEL_ID, "--ctx-size", str(slots * 8192), "--parallel", str(slots), "--no-kv-unified",
                       "--fit", "off", "--n-gpu-layers", "all", "--flash-attn", "on", "-ctk", kv, "-ctv", kv,
                       "--spec-type", spec, "--slots", "--metrics"]
            server = launch(command, args.server.parent, folder / "llama.log")
            info = {"profile": name, "repetition": repetition, "pid": server.pid, "command": command,
                    "configuredSlots": slots, "clientLanes": lanes,
                    "phases": {}}
            report["profiles"][run_name] = info
            print(f"{run_name}: starting isolated llama.cpp PID {server.pid}", flush=True)
            try:
                await_ready(args.port + 2, "/health", server)
                code, _, data = request(args.port + 2, "GET", "/slots")
                slot_rows = json.loads(data)
                info["reportedSlots"] = [{key: row[key] for key in ("id", "n_ctx")} for row in slot_rows]
                if code != 200 or len(slot_rows) != slots or any(row["n_ctx"] != 8192 for row in slot_rows):
                    raise RuntimeError(f"Requested {slots} × 8192 but llama.cpp reported {info['reportedSlots']}")
                info["loadedIdleVramMiB"] = gpu_memory()
                include_mixed = not args.short_only and name in {"s1-c2-f16", "s2-c2-f16"}
                for phase, sample_set, samples in text_phases(args.sample_order, args.samples, include_mixed):
                    info["phases"][phase] = queue_phase(args, desk, scope, meter, folder, phase, sample_set, samples, lanes)
                    info["phaseComparisons"] = phase_comparisons(info["phases"])
                    write_json(args.out / "summary.json", report)
                _, _, metrics = request(args.port + 2, "GET", "/metrics")
                (folder / "llama-metrics.txt").write_bytes(metrics)
            finally:
                info["exitCode"] = terminate(server)
                info["exited"] = server.poll() is not None
                write_json(args.out / "summary.json", report)
    finally:
        if desktop is not None:
            write_json(controls, {"close": True})
            try:
                desktop.wait(timeout=8)
            except subprocess.TimeoutExpired:
                terminate(desktop)
            report["release"]["desktop"] = {"pid": desktop.pid, "exitCode": desktop.returncode}
        if meter is not None:
            meter.close()
            write_json(args.out / "host-telemetry.json", meter.host_samples)
        report["release"]["ports"] = {}
        for port in ports:
            with socket.socket() as probe:
                probe.settimeout(.6)
                report["release"]["ports"][port] = probe.connect_ex(("127.0.0.1", port)) == 0
        report["release"]["vramMiB"] = gpu_memory()
        report["release"]["at"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
        write_json(args.out / "summary.json", report)
        print(json.dumps(report["release"], ensure_ascii=False), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, help="New output directory for the isolated desktop and results")
    parser.add_argument("--survey-only", action="store_true", help="Read host activity without launching inference or the desktop")
    parser.add_argument("--preflight-seconds", type=int, default=12, choices=range(2, 61), metavar="2–60")
    parser.add_argument("--model", type=Path, default=DEFAULT_MODEL, help="Hy-MT2 7B Q4_K_M GGUF (Ollama blob also works)")
    parser.add_argument("--server", type=Path, default=REPO / "dist-portable/llama-review/runtime/llama-server.exe")
    parser.add_argument("--desktop-source", type=Path, default=REPO / "dist-portable")
    parser.add_argument("--frontend", type=Path, default=REPO / "frontend/dist", help="Already built matching frontend assets")
    parser.add_argument("--port", type=int, default=18630, help="First of three consecutive unused IPv4 loopback ports")
    parser.add_argument("--debug-port", type=int, help=argparse.SUPPRESS)
    parser.add_argument("--profiles", nargs="+", choices=PROFILES, default=list(PROFILES))
    parser.add_argument("--samples", type=int, choices=range(2, len(SHORT_PAIRS) + 1), default=len(SHORT_PAIRS), metavar="2–12")
    parser.add_argument("--sample-order", choices=("ab", "ba"), default="ab",
                        help="Assign A/B or B/A to cold and warm-new; warm-repeat uses the warm-new cohort verbatim")
    parser.add_argument("--short-only", action="store_true", help="Skip the short/long interference control")
    parser.add_argument("--repeats", type=int, default=1, help="Independent fresh-server runs of one selected profile")
    args = parser.parse_args()
    if args.survey_only:
        print(json.dumps(host_survey(HostMeter(), args.preflight_seconds), ensure_ascii=False, indent=2))
        return
    if args.out is None:
        parser.error("--out is required for a benchmark run")
    if args.repeats < 1 or (args.repeats > 1 and len(args.profiles) != 1):
        parser.error("--repeats must be positive and requires one --profiles value when repeating")
    for key in ("out", "model", "server", "desktop_source", "frontend"):
        setattr(args, key, getattr(args, key).resolve())
    run(args)


if __name__ == "__main__":
    main()
