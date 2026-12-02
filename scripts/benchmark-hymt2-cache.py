"""Pair prompt-cache settings through the actual LLMChat desktop test queue.

Use --plan-only to prepare plans without starting processes or querying the GPU.
Requires the dependencies and existing desktop assets used by benchmark-hymt2-gpu.py.

    python -X utf8 -B scripts/benchmark-hymt2-cache.py --out tmp/hymt2-cache-run
"""

import argparse
import hashlib
import json
from pathlib import Path
import runpy
import threading
import time
from types import SimpleNamespace


ROOT = Path(__file__).resolve().parent.parent
SAMPLING = {
    "temperature": 0, "seed": 42, "top_k": 1, "top_p": 1, "min_p": 0,
    "repeat_penalty": 1, "presence_penalty": 0, "frequency_penalty": 0,
    "dynatemp_range": 0, "mirostat": 0, "max_tokens": 256, "stream": False,
}
ARMS = ((True, "ab"), (False, "ab"), (False, "ba"), (True, "ba"))


def digest(value):
    raw = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(raw).hexdigest()


def stable_id(source):
    return f"text-v1-{digest([source])}-1"


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def manifest(base):
    cohorts = {name: [pair[index] for pair in base["SHORT_PAIRS"]] for index, name in enumerate("ab")}
    arms = []
    for index, (enabled, order) in enumerate(ARMS, 1):
        name = f"{index:02}-{'on' if enabled else 'off'}-{order}"
        phases = [{"phase": phase, "sampleSet": group, "samples": cohorts[group]}
                  for phase, group in zip(("cold", "warm-new"), order)]
        arms.append({"name": name, "cachePrompt": enabled, "order": order, "phases": phases})
    return {"model": base["MODEL_ID"], "profile": "s2-c2-f16", "contextPerSlot": 8192,
            "sampling": SAMPLING, "serverControls": {"cacheRamMiB": 0, "cacheReuse": 0},
            "requestCount": 96, "sampleIds": {stable_id(s): s for rows in cohorts.values() for s in rows},
            "arms": arms}


class CacheTrial:
    """Adapt the existing benchmark transport, keeping application inference in its queue."""

    def __init__(self, base, compare, out, enabled):
        self.base, self.compare, self.out, self.enabled = base, compare, out, enabled
        self.request = base["request"]
        self.launch = base["launch"]
        self.queue_phase = base["queue_phase"]
        self.current = None
        self.wire = []
        self.lock = threading.Lock()

    def launch_server(self, command, cwd, log_path, env=None, desktop=False):
        if not desktop:
            command = [*command, "--cache-ram", "0", "--cache-reuse", "0"]
            write_json(log_path.parent / "server-command.json", {"command": command, "cwd": str(cwd)})
        return self.launch(command, cwd, log_path, env, desktop=desktop)

    def forward(self, port, method, endpoint, contents=None, headers=None, timeout=4):
        if method != "POST" or endpoint != "/v1/chat/completions":
            return self.request(port, method, endpoint, contents, headers, timeout)
        if self.current is None:
            raise ValueError("Inference arrived outside a desktop queue phase")
        folder, phase, samples = self.current
        payload = json.loads(contents)
        source = "\n".join(m["content"] for m in payload["messages"] if m["role"] == "user")
        if source not in samples or payload.get("model") != self.base["MODEL_ID"]:
            raise ValueError("Unexpected model or source in the isolated queue request")
        # Remove output-length aliases so the forwarded max_tokens has one meaning.
        for alias in ("n_predict", "max_completion_tokens"):
            payload.pop(alias, None)
        payload.update(SAMPLING, cache_prompt=self.enabled)
        equivalent = {key: value for key, value in payload.items() if key != "cache_prompt"}
        row = {"phase": phase, "sampleId": stable_id(source), "source": source,
               "cachePrompt": self.enabled, "effectivePayload": payload,
               "payloadWithoutCacheSha256": digest(equivalent), "started": time.monotonic()}
        try:
            response = self.request(port, method, endpoint, json.dumps(payload, ensure_ascii=False).encode(), headers, timeout)
            status, _, body = response
            value = json.loads(body)
            row.update(httpStatus=status, usage=value.get("usage", {}), timings=value.get("timings", {}),
                       choices=value.get("choices", []), error=value.get("error"))
            return response
        except Exception as error:
            row["transportError"] = str(error)
            raise
        finally:
            row["elapsedMs"] = (time.monotonic() - row["started"]) * 1000
            with self.lock:
                self.wire.append(row)
                with (folder / f"{phase}-wire.jsonl").open("a", encoding="utf-8") as output:
                    output.write(json.dumps(row, ensure_ascii=False) + "\n")

    def cache_proof(self, result, rows, expected):
        if {row["source"] for row in rows} != set(expected):
            raise ValueError("Forwarded requests do not cover the queued sample set")
        cached = evaluated = 0
        for row in rows:
            if row.get("httpStatus") != 200:
                raise ValueError("A model response failed; inspect the preserved wire record")
            timing = row["timings"]
            cache_n = timing.get("cache_n")
            prompt_n = timing.get("prompt_n")
            usage_cache = row["usage"].get("prompt_tokens_details", {}).get("cached_tokens")
            if not isinstance(cache_n, int) or not isinstance(prompt_n, int) or cache_n < 0 or prompt_n < 0:
                raise ValueError("Model response has no valid cache_n/prompt_n evidence")
            if usage_cache is not None and usage_cache != cache_n:
                raise ValueError("Response cache counts disagree")
            if row["choices"][0].get("finish_reason") == "length":
                raise ValueError("A response reached the fixed output limit")
            cached += cache_n
            evaluated += prompt_n
        counters = result["serviceCounters"]
        if (cached, evaluated) != (counters.get("prompt_tokens_cached_total"), counters.get("prompt_tokens_total")):
            raise ValueError("Response totals disagree with llama.cpp phase counters")
        if (not self.enabled and cached != 0) or (self.enabled and cached == 0):
            raise ValueError("Prompt-cache intervention was not demonstrated by model statistics")
        return {"verified": True, "cachedTokens": cached, "evaluatedTokens": evaluated,
                "cachedSharePct": round(100 * cached / (cached + evaluated), 2),
                "evidence": ["timings.cache_n", "timings.prompt_n", "phase Prometheus counter deltas"]}

    def phase(self, args, desktop, scope, meter, folder, phase, group, samples, lanes):
        self.current = folder, phase, samples
        try:
            result = self.queue_phase(args, desktop, scope, meter, folder, phase, group, samples, lanes)
        finally:
            self.current = None
        archive = json.loads((folder / f"{phase}-result.json").read_text(encoding="utf-8"))["archive"]
        run, = archive["runs"]
        if not run.get("textDetails"):
            raise ValueError("The desktop build did not expose per-text archives")
        items = self.compare["read_run"](archive["taskId"], run["runId"], desktop)
        write_json(folder / f"{phase}-items.json", items)
        self.compare["index_rows"](items)
        if {r["id"]: r["source"] for r in items} != {stable_id(s): s for s in samples}:
            raise ValueError("Archived sample IDs or source text differ from the queued fixture")
        if sum(r["status"] == "completed" for r in items) != result["passed"]:
            raise ValueError("Per-text completion count disagrees with the queue summary")
        rows = [row for row in self.wire if row["phase"] == phase]
        # Save raw output before verifying the intervention so a failed check is diagnosable.
        proof = self.cache_proof(result, rows, samples)
        write_json(folder / f"{phase}-cache-proof.json", proof)
        result.update(cacheProof=proof, itemArray=(folder / f"{phase}-items.json").relative_to(self.out).as_posix(),
                      textRunId=run["runId"], wireRequests=len(rows))
        return result

    def phases(self, order, count, include_mixed):
        pairs = self.base["SHORT_PAIRS"][:count]
        return [(phase, group, [pair["ab".index(group)] for pair in pairs])
                for phase, group in zip(("cold", "warm-new"), order)]


def compare_arms(out, plan, summaries):
    pairs = []
    for order in ("ab", "ba"):
        matching = [arm for arm in plan["arms"] if arm["order"] == order]
        on, = [arm for arm in matching if arm["cachePrompt"]]
        off, = [arm for arm in matching if not arm["cachePrompt"]]
        for phase in ("cold", "warm-new"):
            results = [summaries[arm["name"]]["profiles"]["s2-c2-f16"]["phases"][phase] for arm in (off, on)]
            arrays = [json.loads((out / result["itemArray"]).read_text(encoding="utf-8")) for result in results]
            index = [{row["id"]: row for row in rows} for rows in arrays]
            sources = {key: row["source"] for key, row in index[0].items()}
            if sources != {key: row["source"] for key, row in index[1].items()}:
                raise ValueError("Cache arms do not contain identical stable IDs and source text")
            initial_inputs = []
            for arm in (off, on):
                path = out / arm["name"] / "s2-c2-f16" / f"{phase}-wire.jsonl"
                records = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]
                first = {}
                for record in sorted(records, key=lambda row: row["started"]):
                    first.setdefault(record["sampleId"], record["payloadWithoutCacheSha256"])
                initial_inputs.append(first)
            if initial_inputs[0] != initial_inputs[1]:
                raise ValueError("Model-bound messages or generation options differ between cache arms")
            rows = [{"id": key, "source": source, "off": index[0][key], "on": index[1][key]}
                    for key, source in sources.items()]
            pairs.append({"order": order, "phase": phase, "equivalentInitialModelInputs": True,
                          "offArray": results[0]["itemArray"], "onArray": results[1]["itemArray"],
                          "differentFinalText": sum(r["off"].get("finalTranslation") != r["on"].get("finalTranslation") for r in rows),
                          "offProof": results[0]["cacheProof"], "onProof": results[1]["cacheProof"], "items": rows})
    return pairs


def execute(args, base, compare, plan):
    summaries = {}
    functions = base["run"].__globals__
    original = {key: functions[key] for key in ("request", "launch", "queue_phase", "text_phases")}
    dependencies = {**base, **original}
    try:
        for arm in plan["arms"]:
            trial = CacheTrial(dependencies, compare, args.out, arm["cachePrompt"])
            functions.update(request=trial.forward, launch=trial.launch_server, queue_phase=trial.phase,
                             text_phases=trial.phases)
            params = SimpleNamespace(out=args.out / arm["name"], port=args.port, debug_port=None,
                model=args.model, server=args.server, desktop_source=args.desktop_source, frontend=args.frontend,
                profiles=["s2-c2-f16"], samples=12, sample_order=arm["order"], short_only=True, repeats=1,
                preflight_seconds=12)
            base["run"](params)
            summary = json.loads((params.out / "summary.json").read_text(encoding="utf-8"))
            host = json.loads((params.out / "host-telemetry.json").read_text(encoding="utf-8"))
            flags = [sample for sample in [*summary["preflight"], *host] if sample["flags"]]
            summaries[arm["name"]] = summary
            write_json(args.out / "progress.json", summaries)
            if flags:
                write_json(args.out / "contention.json", flags)
                raise ValueError("Contention detected; the affected arm needs a new granted window")
            if any(summary["release"]["ports"].values()):
                raise ValueError("An isolated benchmark port remains open")
    finally:
        functions.update(original)
    pairs = compare_arms(args.out, plan, summaries)
    write_json(args.out / "paired-report.json", {"plan": plan, "pairs": pairs, "summaries": summaries})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path, help="New output directory")
    parser.add_argument("--plan-only", action="store_true", help="Write the 96-request design without starting any processes")
    parser.add_argument("--port", type=int, default=18710, help="First of three consecutive unused loopback ports")
    parser.add_argument("--model", type=Path)
    parser.add_argument("--server", type=Path, default=ROOT / "dist-portable/llama-review/runtime/llama-server.exe")
    parser.add_argument("--desktop-source", type=Path, default=ROOT / "dist-portable")
    parser.add_argument("--frontend", type=Path, default=ROOT / "frontend/dist")
    args = parser.parse_args()
    base = runpy.run_path(str(ROOT / "scripts/benchmark-hymt2-gpu.py"))
    compare = runpy.run_path(str(ROOT / "scripts/compare-text-archives.py"))
    args.model = args.model or base["DEFAULT_MODEL"]
    for name in ("out", "model", "server", "desktop_source", "frontend"):
        setattr(args, name, getattr(args, name).resolve())
    args.out.mkdir(parents=True)
    plan = manifest(base)
    write_json(args.out / "plan.json", plan)
    if args.plan_only:
        print(f"Prepared {plan['requestCount']} requests in {args.out / 'plan.json'}")
        return
    execute(args, base, compare, plan)


if __name__ == "__main__":
    main()
