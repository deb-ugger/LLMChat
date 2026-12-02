"""Compare logical batch budgets on a fixed two-slot desktop translation queue.

    python -X utf8 -B scripts/benchmark-hymt2-mixed.py --out tmp/hymt2-mixed-run

--plan-only writes fixtures and configuration without starting processes or GPU queries.
"""

import argparse
import json
from pathlib import Path
import re
import runpy
import time
from types import SimpleNamespace


ROOT = Path(__file__).resolve().parent.parent
BASE = runpy.run_path(str(ROOT / "scripts/benchmark-hymt2-gpu.py"))
CACHE = runpy.run_path(str(ROOT / "scripts/benchmark-hymt2-cache.py"))
COMPARE = runpy.run_path(str(ROOT / "scripts/compare-text-archives.py"))
WRITE = CACHE["write_json"]
SAMPLING = {**CACHE["SAMPLING"], "max_tokens": 2048}
LONG_SEGMENTS = [
    {"name": "harbor", "anchors": ["HARBOR7319", "HARBOR4826", "HARBOR9507"], "parts": [
        "夜明け前、港の係員は運搬船の到着予定を確認した。北の桟橋では木箱の積み替えを行うため、漁船は東側の細い水路を通ることになっていた。"
        "見習いは倉庫から白い旗を持ち出し、船が近づいたら鐘を二回鳴らすよう指示を受けた。潮が高い間は階段の下まで水が届くので、荷物を地面に置いてはいけない。"
        "荷札に書かれた番号と受領表を照合したところ、一つの箱だけ宛先が違っていた。係員はその箱を別の台に移し、正しい送り先を調べ始めた。",
        "昼過ぎに船長が現れ、宛先の違う箱には灯台の修理道具が入っていると説明した。係員は送り先の村へ使いを出し、誤配を防ぐため受領表に理由を書き添えた。"
        "残りの荷物は乾いた布で覆い、雨が降り始める前に屋根のある通路へ運んだ。見習いは最後の台車を押したあと、桟橋に置き忘れた縄を回収した。"
        "夕方の点検では木箱の数と荷札の向きをもう一度確かめた。受領者の署名が揃うまで倉庫の扉は閉めず、未確認の箱は翌朝の便に混ぜないことにした。"]},
    {"name": "archive", "anchors": ["ARCHIVE2648", "ARCHIVE5793", "ARCHIVE8162"], "parts": [
        "図書館の地下室で水漏れが見つかり、司書は古い台帳を上の階へ運ぶ準備をした。床に近い棚の本から先に取り出し、濡れた表紙が隣の本に触れないよう間隔を空けた。"
        "作業を手伝う学生には紙の札を渡し、元の棚の位置を必ず記録するよう頼んだ。製本の糸が弱くなった台帳は無理に開かず、平らな板に載せて運ぶ必要があった。"
        "司書は別室の窓を少し開けたが、風で薄いページがめくれないよう衝立の位置も調整した。",
        "修復担当者は湿った紙を急に暖めると変形すると説明し、暖房の近くに台帳を並べないよう注意した。学生は乾いた紙を挟む作業を手伝い、取り替えた時刻を一覧表に記入した。"
        "夕方になると閲覧室を片付け、運び出した資料の番号を元の記録と突き合わせた。表紙の読めない一冊には仮の番号を付け、同じ年代の目録から題名を探すことにした。"
        "翌日の担当者が作業を続けられるよう、未処理の資料と確認済みの資料を別々の机に置き、鍵の保管場所を引き継ぎ帳に残した。"]},
    {"name": "orchard", "anchors": ["ORCHARD3984", "ORCHARD6271", "ORCHARD1058"], "parts": [
        "山あいの果樹園では朝の冷え込みが続き、管理人は苗木の根元に敷いた藁の状態を調べていた。南側の斜面は日当たりがよいが、谷から吹く風が強いため支柱の結び目も緩みやすかった。"
        "助手は畑の端から順に歩き、倒れかけた支柱に赤い布を結んだ。まだ凍っている地面に水を流すと通路が滑りやすくなるので、水路の板は日が高くなるまで外さない約束だった。"
        "管理人は昨日の作業記録を見ながら、肥料を置く場所と道具を戻す場所を確認した。",
        "午後には地面が柔らかくなり、二人は印を付けた支柱を立て直した。枝に結ぶ紐はきつく締めすぎず、幹が育つ余裕を残す必要があった。助手は古い紐を袋に集め、鳥が巣の材料に持っていかないよう口を閉じた。"
        "水路を開く前には落ち葉を取り除き、水が一か所に溜まらないか上流から下流まで見回った。夕方の風が冷たくなったころ、管理人は苗木に覆いを掛けるよう指示した。"
        "最後に作業人数と貸し出した道具の数を照合し、戻っていない鋏を倉庫の入口で探してから、その日の作業を終えた。"]},
]
LONG_SOURCE = "\n\n".join(
    segment["anchors"][0] + segment["parts"][0] + segment["anchors"][1] +
    segment["parts"][1] + segment["anchors"][2] for segment in LONG_SEGMENTS)
MIN_SEGMENT_RATIO = .45


def phases():
    return [("warmup", "b", [pair[1] for pair in BASE["SHORT_PAIRS"]]),
            ("mixed", "long-and-a", [LONG_SOURCE, *[pair[0] for pair in BASE["SHORT_PAIRS"][:11]]])]


def manifest():
    samples = [{"phase": phase, "sampleSet": group, "samples": [
        {"id": CACHE["stable_id"](source), "source": source, "chars": len(source),
         "utf8Bytes": len(source.encode()), "kind": "long" if source == LONG_SOURCE else "short"}
        for source in rows]} for phase, group, rows in phases()]
    if len(LONG_SOURCE) > 2000:
        raise ValueError("Long fixture exceeds the desktop plan's 2000-character limit")
    return {"model": BASE["MODEL_ID"], "profile": "s2-c2-f16", "contextPerSlot": 8192,
            "sampling": SAMPLING, "cachePrompt": True, "cacheRamMiB": 0, "cacheReuse": 0,
            "batchSizes": [512, 2048], "ubatchSize": 512, "phases": samples,
            "totalRequests": 48, "scoredRequests": 24,
            "longFixture": {"segments": LONG_SEGMENTS, "minIntervalCharRatio": MIN_SEGMENT_RATIO,
                            "checks": ["each literal anchor once, in source order", "Chinese prose between anchors",
                                       "per-interval minimum coverage", "no residual Japanese kana"],
                            "scope": "Synthetic segment coverage; detailed translation accuracy requires review"},
            "inputTokens": "Measured from model response usage and timings during the granted run"}


def segment_coverage(text):
    checks = []
    for segment in LONG_SEGMENTS:
        anchors = segment["anchors"]
        positions = [text.find(anchor) for anchor in anchors]
        counts = [text.count(anchor) for anchor in anchors]
        ordered = all(count == 1 for count in counts) and positions == sorted(positions)
        intervals = []
        if ordered:
            for index, original in enumerate(segment["parts"]):
                translated = text[positions[index] + len(anchors[index]):positions[index + 1]]
                original_chars = len(re.sub(r"\s", "", original))
                translated_chars = len(re.sub(r"\s", "", translated))
                ratio = translated_chars / original_chars
                chinese = bool(re.search(r"[\u4e00-\u9fff]", translated))
                japanese = bool(re.search(r"[\u3041-\u3096\u30a1-\u30fa]", translated))
                intervals.append({"sourceChars": original_chars, "translatedChars": translated_chars,
                    "ratio": round(ratio, 3), "passed": ratio >= MIN_SEGMENT_RATIO and chinese and not japanese})
        checks.append({"name": segment["name"], "anchorCounts": dict(zip(anchors, counts)),
                       "anchorsInOrder": ordered, "intervals": intervals,
                       "passed": ordered and all(interval["passed"] for interval in intervals)})
    all_anchors = [anchor for segment in LONG_SEGMENTS for anchor in segment["anchors"]]
    positions = [text.find(anchor) for anchor in all_anchors]
    global_order = all(pos >= 0 for pos in positions) and positions == sorted(positions)
    return {"passed": global_order and all(check["passed"] for check in checks),
            "segmentsInOrder": global_order, "coveredSegments": sum(check["passed"] for check in checks),
            "expectedSegments": len(LONG_SEGMENTS), "segments": checks}


def long_quality(items, rows):
    item, = [item for item in items if item["source"] == LONG_SOURCE]
    calls = sorted((row for row in rows if row["source"] == LONG_SOURCE), key=lambda row: row["started"])
    raw = calls[-1]["choices"][0]["message"].get("content", "")
    final_check = segment_coverage(item.get("finalTranslation", ""))
    raw_check = segment_coverage(raw)
    return {"passed": item["status"] == "completed" and final_check["passed"] and raw_check["passed"],
            "queueStatus": item["status"], "finalTranslation": final_check, "rawModelOutput": raw_check}


def batch_proof(log_path, batch_size):
    log = log_path.read_text(encoding="utf-8", errors="replace")
    observed = {key: sorted({int(n) for n in re.findall(rf"\b{key}\s*=\s*(\d+)", log)})
                for key in ("n_batch", "n_ubatch")}
    if observed != {"n_batch": [batch_size], "n_ubatch": [512]}:
        raise ValueError(f"Runtime batch settings were not confirmed in llama.log: {observed}")
    return {"verified": True, **observed, "evidence": str(log_path)}


def overlap_proof(rows, snapshots, server_log):
    long_tokens = {r["usage"]["prompt_tokens"] for r in rows if r["source"] == LONG_SOURCE}
    short_tokens = {r["usage"]["prompt_tokens"] for r in rows if r["source"] != LONG_SOURCE}
    if not long_tokens or not short_tokens or min(long_tokens) <= max(short_tokens):
        raise ValueError("Reported prompt lengths cannot distinguish long and short slot workloads")
    # /slots n_prompt_tokens includes the growing sequence. Join the immutable
    # initial prompt length from the server log by both slot and task identity.
    initial_lengths = {(int(slot), int(task)): int(tokens) for slot, task, tokens in re.findall(
        r"id\s+(\d+)\s*\| task\s+(\d+)\s*\| new prompt,.*?task\.n_tokens\s*=\s*(\d+)", server_log)}
    matches = []
    for snapshot in snapshots:
        active = [{**s, "initialPromptTokens": initial_lengths.get((s["id"], s["id_task"]))}
                  for s in snapshot["slots"] if s["is_processing"]]
        long_slots = [s for s in active if s["initialPromptTokens"] in long_tokens]
        short_slots = [s for s in active if s["initialPromptTokens"] in short_tokens]
        for long_slot in long_slots:
            for short_slot in short_slots:
                if long_slot["id"] != short_slot["id"]:
                    matches.append({"at": snapshot["at"], "long": long_slot, "short": short_slot})
    return {"verified": bool(matches), "matchingSamples": len(matches),
            "longPromptTokens": sorted(long_tokens), "shortPromptTokens": sorted(short_tokens),
            "firstConcurrentSlots": matches[0] if matches else None,
            "evidence": "Two distinct active /slots entries joined by slot/task IDs to initial prompt lengths in llama.log and response usage"}


class MixedTrial(CACHE["CacheTrial"]):
    def __init__(self, base, compare, out, batch_size):
        super().__init__(base, compare, out, True)
        self.batch_size = batch_size
        self.slot_samples = []

    def launch_server(self, command, cwd, log_path, env=None, desktop=False):
        if not desktop:
            command = [*command, "--batch-size", str(self.batch_size), "--ubatch-size", "512", "-lv", "4"]
        return super().launch_server(command, cwd, log_path, env, desktop)

    def forward(self, port, method, endpoint, contents=None, headers=None, timeout=4):
        current = self.current
        response = super().forward(port, method, endpoint, contents, headers, timeout)
        if method == "GET" and endpoint == "/slots" and current is not None and response[0] == 200:
            folder, phase, _ = current
            row = {"at": time.monotonic(), "phase": phase, "slots": json.loads(response[2])}
            with self.lock:
                self.slot_samples.append(row)
                with (folder / f"{phase}-slots.jsonl").open("a", encoding="utf-8") as output:
                    output.write(json.dumps(row) + "\n")
        return response

    def phases(self, order, count, include_mixed):
        return phases()

    def phase(self, args, desktop, scope, meter, folder, phase, group, samples, lanes):
        # Confirm the logical/physical budgets before any queued inference is started.
        budget = batch_proof(folder / "llama.log", self.batch_size)
        WRITE(folder / "batch-proof.json", budget)
        result = super().phase(args, desktop, scope, meter, folder, phase, group, samples, lanes)
        if phase != "mixed":
            return result
        rows = [row for row in self.wire if row["phase"] == phase]
        slots = [row for row in self.slot_samples if row["phase"] == phase]
        items = json.loads((self.out / result["itemArray"]).read_text(encoding="utf-8"))
        metrics = {}
        for name, is_long in (("long", True), ("short", False)):
            calls = [row for row in rows if (row["source"] == LONG_SOURCE) == is_long]
            outcomes = [row for row in items if (row["source"] == LONG_SOURCE) == is_long]
            metrics[name] = {
                "selected": len(outcomes), "completed": sum(row["status"] == "completed" for row in outcomes),
                "failed": [row for row in outcomes if row["status"] != "completed"],
                "requests": len(calls), "http2xx": sum(200 <= row["httpStatus"] < 300 for row in calls),
                "p95Ms": BASE["percentile"]([row["elapsedMs"] for row in calls], .95),
                "prefillMsRequestSum": sum(row["timings"]["prompt_ms"] for row in calls),
                "prefillP95Ms": BASE["percentile"]([row["timings"]["prompt_ms"] for row in calls], .95),
                "evaluatedPromptTokens": sum(row["timings"]["prompt_n"] for row in calls),
                "cachedPromptTokens": sum(row["timings"]["cache_n"] for row in calls),
            }
        concurrent = overlap_proof(rows, slots, (folder / "llama.log").read_text(encoding="utf-8", errors="replace"))
        quality = long_quality(items, rows)
        WRITE(folder / "mixed-quality.json", quality)
        WRITE(folder / "mixed-measurements.json", {"groups": metrics, "overlap": concurrent, "batch": budget,
                                                  "segmentQuality": quality})
        if not concurrent["verified"]:
            raise ValueError("No server observation confirms a long and short request active together; see mixed-slots.jsonl")
        if metrics["long"]["evaluatedPromptTokens"] <= 512:
            raise ValueError("The long request did not exceed the smaller logical batch budget")
        result.update(groups=metrics, serverOverlap=concurrent, batchProof=budget, segmentQuality=quality)
        return result


def compare_runs(out, summaries):
    wire = []
    for batch_size, summary in summaries.items():
        folder = out / f"b{batch_size}" / "s2-c2-f16"
        records = [json.loads(line) for line in (folder / "mixed-wire.jsonl").read_text(encoding="utf-8").splitlines()]
        first = {}
        for row in sorted(records, key=lambda item: item["started"]):
            first.setdefault(row["sampleId"], row["payloadWithoutCacheSha256"])
        wire.append(first)
    if wire[0] != wire[1] or len(wire[0]) != 12:
        raise ValueError("The two batch budgets received different initial inference inputs")
    metrics = {size: summary["profiles"]["s2-c2-f16"]["phases"]["mixed"] for size, summary in summaries.items()}
    comparable = all(result["segmentQuality"]["passed"] and not result["groups"]["short"]["failed"] for result in metrics.values())
    changes = {name: round(100 * (metrics[2048][name] - metrics[512][name]) / metrics[512][name], 2)
               for name in ("queueSeconds", "passedPerSec", "p95Ms") if comparable and metrics[512][name]}
    WRITE(out / "mixed-report.json", {"equivalentInitialModelInputs": True, "change2048From512Pct": changes,
                                      "performanceComparable": comparable,
                                      "measurements": metrics, "summaries": summaries})


def execute(args):
    namespace = BASE["run"].__globals__
    original = {name: namespace[name] for name in ("launch", "request", "queue_phase", "text_phases")}
    dependencies = {**BASE, **original}
    sampling_globals = CACHE["CacheTrial"].forward.__globals__
    original_sampling = sampling_globals["SAMPLING"]
    summaries = {}
    try:
        sampling_globals["SAMPLING"] = SAMPLING
        for batch_size in (512, 2048):
            trial = MixedTrial(dependencies, COMPARE, args.out, batch_size)
            namespace.update(launch=trial.launch_server, request=trial.forward, queue_phase=trial.phase, text_phases=trial.phases)
            params = SimpleNamespace(out=args.out / f"b{batch_size}", port=args.port, debug_port=None,
                model=args.model, server=args.server, desktop_source=args.desktop_source, frontend=args.frontend,
                profiles=["s2-c2-f16"], samples=12, sample_order="ab", short_only=True, repeats=1, preflight_seconds=12)
            BASE["run"](params)
            summary = json.loads((params.out / "summary.json").read_text(encoding="utf-8"))
            host = json.loads((params.out / "host-telemetry.json").read_text(encoding="utf-8"))
            flags = [s for s in [*summary["preflight"], *host] if s["flags"]]
            summaries[batch_size] = summary
            WRITE(args.out / "progress.json", summaries)
            if flags:
                WRITE(args.out / "contention.json", flags)
                raise ValueError("External contention detected; keep this run for diagnosis and repeat in a granted window")
            if any(summary["release"]["ports"].values()):
                raise ValueError("An isolated benchmark port remains open")
    finally:
        namespace.update(original)
        sampling_globals["SAMPLING"] = original_sampling
    compare_runs(args.out, summaries)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path, help="New output directory")
    parser.add_argument("--plan-only", action="store_true", help="Write fixtures without starting processes")
    parser.add_argument("--port", type=int, default=18720, help="First of three unused loopback ports")
    parser.add_argument("--model", type=Path, default=BASE["DEFAULT_MODEL"])
    parser.add_argument("--server", type=Path, default=ROOT / "dist-portable/llama-review/runtime/llama-server.exe")
    parser.add_argument("--desktop-source", type=Path, default=ROOT / "dist-portable")
    parser.add_argument("--frontend", type=Path, default=ROOT / "frontend/dist")
    args = parser.parse_args()
    for name in ("out", "model", "server", "desktop_source", "frontend"):
        setattr(args, name, getattr(args, name).resolve())
    args.out.mkdir(parents=True)
    plan = manifest()
    WRITE(args.out / "plan.json", plan)
    if args.plan_only:
        print(f"Prepared {plan['totalRequests']} requests, of which {plan['scoredRequests']} are mixed workload, in {args.out / 'plan.json'}")
        return
    execute(args)


if __name__ == "__main__":
    main()
