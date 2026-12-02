import json
import runpy
from pathlib import Path


export = runpy.run_path(str(Path(__file__).with_name("export-game-trace.py")))["export"]
task = {"beginTime": "2026-12-02T09:00:00Z", "endedAt": "2026-12-02T09:00:10Z", "taskId": "task",
        "step": "recognize", "timing": {"queueMs": 15}, "benchmark": {"queueId": "queue"},
        "longestWindows": {"saveMs": {"beginUnixMs": 1796202001000, "durationMs": 4}}}
http = {"stage": "request_end", "id": "request", "performanceTaskId": "task", "outcome": "TIMEOUT",
        "httpBeginUnixMs": 1796202001000, "httpMs": 700, "headersMs": 50, "transportStage": "read_body"}


def log(record):
    return {"kind": "backend-stderr", "message": "backend_pid=321; [game-model] " + json.dumps(record)}


trace = export([task, task, {"taskId": "old"}], [log(http), log(http), log({"stage": "request_end"})])
events = trace["traceEvents"]
spans = [event for event in events if event["ph"] == "X"]
assert [event["dur"] for event in spans] == [10000000, 4000, 700000]
assert all(event["args"]["taskId"] == "task" for event in spans)
assert spans[0]["args"]["queueId"] == "queue" and spans[0]["args"]["workTimingMs"]["queueMs"] == 15
assert spans[-1]["args"]["outcome"] == "TIMEOUT" and spans[-1]["args"]["transportStage"] == "read_body"
assert [(event["name"], event["ts"]) for event in events if event["ph"] == "i"] == [
    ("Response headers", 1796202001050000)]
assert trace["missingTimestamps"] == {"taskTime": 1, "httpTime": 1}
print("PASS task, queue, HTTP, last known milestones, absent timestamps and duplicate snapshots")
