"""Export measured game task and model HTTP intervals to a Perfetto JSON trace.

Example: python scripts/export-game-trace.py path/to/data/logs -o game-trace.json
"""
import argparse
import json
import math
from datetime import datetime
from itertools import chain
from pathlib import Path


def millis(value):
    return isinstance(value, (float, int)) and not isinstance(value, bool) and math.isfinite(value) and value >= 0


def stamp(iso_time):
    if not iso_time:
        return None
    value = datetime.fromisoformat(iso_time.replace("Z", "+00:00"))
    if value.tzinfo is None:
        raise ValueError(f"Timestamp missing time zone: {iso_time}")
    return value.timestamp() * 1000


def lines(path):
    with path.open(encoding="utf-8-sig") as stream:
        for number, line in enumerate(stream, 1):
            if line.strip():
                try:
                    yield json.loads(line)
                except ValueError as error:
                    raise ValueError(f"{path}:{number}: {error}") from error


def http_rows(runtime):
    for row in runtime:
        if row.get("kind") != "backend-stderr":
            continue
        for line in row.get("message", "").splitlines():
            for marker in ("[game-model] ", "[mosaic-review] "):
                if marker in line:
                    event = json.loads(line.split(marker, 1)[1])
                    if event.get("stage") == "request_end":
                        yield event
                    break


def export(archive, runtime):
    events, tracks = [], {}
    unknown = {"taskTime": 0, "httpTime": 0}

    def track(pid, key, label):
        if (pid, key) not in tracks:
            tid = len(tracks) + 1
            tracks[pid, key] = tid
            events.append({"ph": "M", "name": "thread_name", "pid": pid, "tid": tid, "args": {"name": label}})
        return tracks[pid, key]

    def span(pid, tid, name, start, duration, args):
        events.append({"ph": "X", "cat": "game", "name": name, "pid": pid, "tid": tid,
                       "ts": round(start * 1000), "dur": round(duration * 1000), "args": args})

    for pid, name in ((1, "Game workflow"), (2, "Model HTTP")):
        events.append({"ph": "M", "name": "process_name", "pid": pid, "tid": 0, "args": {"name": name}})
    # A resumed task has cumulative snapshots. A segment's timestamps identify
    # its actual execution slice. Older archives may contain only its envelope.
    seen_segments, windows = set(), {}
    for row in archive:
        task = row.get("taskId")
        if not task:
            continue
        step = row.get("step") or "task"
        segment = row.get("systemPerformanceSegment") or {}
        known_segment = bool(segment.get("beginTime") and segment.get("endedAt"))
        bounds = segment if known_segment else row
        start, end = stamp(bounds.get("beginTime")), stamp(bounds.get("endedAt"))
        if start is None or end is None or end < start:
            unknown["taskTime"] += 1
            continue
        if (task, start, end) not in seen_segments:
            seen_segments.add((task, start, end))
            args = {"taskId": task, "reason": row.get("reason"), "cumulativeActiveMs": row.get("elapsedMs"),
                    "wallTimingMs": row.get("wallTiming", {}), "workTimingMs": row.get("timing", {})}
            queue = (row.get("benchmark") or {}).get("queueId")
            if queue:
                args["queueId"] = queue
            name = step if known_segment else step + " (task envelope)"
            span(1, track(1, task, f"{step} / {task}"), name, start, end - start, args)
        for phase, window in (row.get("longestWindows") or {}).items():
            start, duration = window["beginUnixMs"], window["durationMs"]
            if millis(start) and millis(duration) and duration > windows.get((task, phase), (0, -1))[1]:
                windows[task, phase] = start, duration
    for (task, phase), (start, duration) in windows.items():
        span(1, track(1, (task, phase), phase + " / " + task), phase + " (longest completed interval)",
             start, duration, {"taskId": task})

    seen_requests = set()
    for row in http_rows(runtime):
        request = row.get("id")
        start, duration = row.get("httpBeginUnixMs"), row.get("httpMs")
        if not millis(start) or not millis(duration):
            unknown["httpTime"] += 1
            continue
        if (request, start) in seen_requests:
            continue
        seen_requests.add((request, start))
        task = row.get("performanceTaskId")
        name = row.get("endpoint") or "model"
        tid = track(2, (request, start), name + " / " + str(request))
        args = {key: row[key] for key in ("model", "outcome", "status", "sendAttempted", "transportStage",
                                          "winHttpError", "serviceTiming") if key in row}
        args["requestId"] = request
        if task:
            args["taskId"] = task
        span(2, tid, name, start, duration, args)
        for field, label in (("headersMs", "Response headers"), ("firstBodyMs", "First body bytes")):
            offset = row.get(field)
            if millis(offset) and offset <= duration:
                events.append({"ph": "i", "s": "t", "cat": "http", "pid": 2, "tid": tid, "name": label,
                               "ts": round((start + offset) * 1000), "args": {"requestId": request}})
    return {"traceEvents": events, "displayTimeUnit": "ms", "missingTimestamps": unknown}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("logs", type=Path, help="data/logs directory with game-performance.jsonl")
    parser.add_argument("-o", "--output", type=Path, required=True)
    args = parser.parse_args()
    performance_log = args.logs / "game-performance.jsonl"
    runtime_logs = [args.logs / name for name in ("runtime.previous.log", "runtime.log")]
    if args.output.resolve() in [p.resolve() for p in [performance_log, *runtime_logs]]:
        parser.error("Choose an output file separate from the input logs")
    result = export(lines(performance_log), chain.from_iterable(lines(path) for path in runtime_logs if path.exists()))
    args.output.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    spans = sum(event["ph"] == "X" for event in result["traceEvents"])
    print(f"{spans} measured spans; missing timestamps: {result['missingTimestamps']}; {args.output}")
