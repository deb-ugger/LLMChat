"""Compare two actual LLMChat text benchmark runs against the same references."""
import argparse
import json
import math
import os
from pathlib import Path
import random
import subprocess
import sys
from uuid import uuid4


ROOT = Path(__file__).resolve().parents[1]


def load_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def read_run(task_id, run_id, app):
    rows = []
    total = None
    while True:
        request = dict(version=1, requestId=str(uuid4()), operation="results", taskId=task_id,
                       runId=run_id, offset=len(rows), limit=100)
        command = ("[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); "
                   "& $env:LLMCHAT_COMPARE_CLI -ApplicationDirectory $env:LLMCHAT_COMPARE_APP "
                   "-RequestJson $env:LLMCHAT_COMPARE_REQUEST; exit $LASTEXITCODE")
        result = subprocess.run(["pwsh.exe", "-NoProfile", "-NonInteractive", "-Command", command],
                                capture_output=True, text=True, encoding="utf-8", timeout=55,
                                env={**os.environ, "LLMCHAT_COMPARE_APP": str(app),
                                     "LLMCHAT_COMPARE_CLI": str(ROOT / "scripts/test-queue.ps1"),
                                     "LLMCHAT_COMPARE_REQUEST": json.dumps(request)})
        if not result.stdout.strip():
            raise ValueError(result.stderr.strip() or "队列客户端没有返回结果")
        reply = json.loads(result.stdout)
        if not reply["ok"]:
            raise ValueError(reply["error"]["message"])
        page = reply["data"]
        if (page.get("kind") != "text" or page.get("runId") != run_id or
                page.get("taskId") != task_id or page.get("offset") != len(rows)):
            raise ValueError("返回的正文归档或分页位置不符")
        if total is None:
            total = page["total"]
        elif total != page["total"]:
            raise ValueError("读取期间归档数量已变化")
        rows.extend(page["items"])
        if page.get("nextOffset") is None:
            if len(rows) != total:
                raise ValueError("逐条归档缺页")
            return rows
        if not page["items"] or page["nextOffset"] != len(rows) or len(rows) >= total:
            raise ValueError("正文归档返回了无效的下一页")


def index_rows(rows):
    by_id, by_source = {}, {}
    for row in rows:
        source = row["source"]
        variants = row.get("variants", [])
        if row["id"] in by_id:
            raise ValueError(f"正文归档中样本 ID 重复：{row['id']}")
        by_id[row["id"]] = (source, row)
        by_source.setdefault(source, []).append(row["id"])
        for variant in variants:
            if variant["id"] == row["id"]:
                continue
            if variant["id"] in by_id:
                raise ValueError(f"正文归档中场景 ID 重复：{variant['id']}")
            by_id[variant["id"]] = (source, variant)
    return by_id, by_source


def align(refs, baseline, candidate):
    indexes = [index_rows(baseline), index_rows(candidate)]
    seen = set()
    if not isinstance(refs, list) or not refs:
        raise ValueError("参考集必须是非空数组")
    for ref in refs:
        if not isinstance(ref.get("reference"), str) or not ref["reference"].strip():
            raise ValueError("每个样本都需要非空参考译文")
        pair = []
        for by_id, by_source in indexes:
            key = ref.get("id")
            if not key:
                choices = by_source.get(ref.get("source"), [])
                if len(choices) != 1:
                    raise ValueError(f"原文不存在或重复，请用稳定 ID 指定：{ref.get('source')}")
                key = choices[0]
            if key not in by_id:
                raise ValueError(f"归档中缺少参考样本：{key}")
            source, row = by_id[key]
            if len(row.get("variants", [])) > 1:
                raise ValueError(f"多场景原文需要分别指定场景 ID：{key}")
            if "source" in ref and source != ref["source"]:
                raise ValueError(f"参考集原文与归档不符：{key}")
            text = row.get("finalTranslation") or ""
            if row["status"] == "completed" and not text.strip():
                raise ValueError(f"完成项缺少最终译文：{key}")
            pair.append((key, source, row["status"], text))
        if pair[0][:2] != pair[1][:2] or pair[0][0] in seen:
            raise ValueError("基线和候选样本身份不同，或参考集中样本重复")
        seen.add(pair[0][0])
        yield ref, pair


def compare(refs, baseline, candidate, metric, repetitions, seed):
    samples, hypotheses = [], [[], []]
    references, deltas = [], []
    for ref, pair in align(refs, baseline, candidate):
        reference = ref["reference"]
        references.append(reference)
        summary = {"id": pair[0][0], "source": pair[0][1], "reference": reference}
        for field in ("speaker", "context"):
            if field in ref:
                summary[field] = ref[field]
        scores = []
        for i, name in enumerate(("baseline", "candidate")):
            _, _, status, text = pair[i]
            delivered = text if status == "completed" else ""
            hypotheses[i].append(delivered)
            score = metric.sentence_score(delivered, [reference]).score if delivered else 0.0
            summary[name] = {"status": status, "translation": text, "sentenceChrF": score}
            scores.append(score)
        deltas.append(scores[1] - scores[0])
        samples.append(summary)
    count = len(samples)
    # Resampling the paired sentence deltas estimates an interval for their mean.
    rng = random.Random(seed)
    estimates = sorted(sum(rng.choices(deltas, k=count)) / count for _ in range(repetitions))
    systems = {}
    for i, name in enumerate(("baseline", "candidate")):
        systems[name] = {"delivered": sum(bool(text) for text in hypotheses[i]),
                         "corpusChrF": metric.corpus_score(hypotheses[i], [references]).score}
    return {"count": count, "systems": systems, "signature": str(metric.get_signature()),
            "meanPairedSentenceDelta": sum(deltas) / count,
            "pairedSentenceDelta95": [estimates[math.floor(.025 * (repetitions - 1))],
                                      estimates[math.ceil(.975 * (repetitions - 1))]],
            "bootstrapSamples": repetitions, "seed": seed, "samples": samples}


def blind_review(samples, seed):
    rng = random.Random(seed)
    sheet, key = [], {}
    for sample in samples:
        left, right = ("baseline", "candidate") if rng.getrandbits(1) else ("candidate", "baseline")
        entry = {k: sample[k] for k in ("id", "source", "speaker", "context") if k in sample}
        for label, system in (("A", left), ("B", right)):
            result = sample[system]
            entry[label] = result["translation"] if result["status"] == "completed" else ""
        sheet.append({**entry, "choice": "", "errorCategory": "", "severity": "", "note": ""})
        key[sample["id"]] = left
    return sheet, key


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--references", required=True, type=Path)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--archives", nargs=2, type=Path, metavar=("BASELINE_JSON", "CANDIDATE_JSON"))
    group.add_argument("--runs", nargs=4, metavar=("BASE_TASK", "BASE_RUN", "CAND_TASK", "CAND_RUN"))
    parser.add_argument("--app", type=Path, default=ROOT / "dist-portable")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--blind-review", type=Path, help="生成仅含 A/B 译文和空白人工评价的 JSON")
    parser.add_argument("--resamples", type=int, default=1000)
    parser.add_argument("--seed", type=int, default=111)
    args = parser.parse_args()
    sources = {p.resolve() for p in [args.references, *(args.archives or [])]}
    if args.output.resolve() in sources:
        parser.error("评测报告与输入文件需要使用不同路径")
    if args.blind_review and args.blind_review.resolve() in sources | {args.output.resolve()}:
        parser.error("盲评表需要使用独立路径")
    if args.resamples < 100:
        parser.error("--resamples 至少为 100")
    try:
        from sacrebleu.metrics import CHRF
    except ImportError:
        parser.error("需要安装 sacrebleu 2.x 才能计算 chrF")
    if args.runs:
        data = [read_run(*args.runs[offset:offset+2], args.app.resolve()) for offset in (0, 2)]
    else:
        data = [load_json(path) for path in args.archives]
    report = compare(load_json(args.references), *data, CHRF(), args.resamples, args.seed)
    if args.blind_review:
        sheet, report["blindReviewSystemA"] = blind_review(report["samples"], args.seed)
        with args.blind_review.open("x", encoding="utf-8") as out:
            json.dump(sheet, out, ensure_ascii=False, indent=2)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k: v for k, v in report.items() if k not in ("samples", "blindReviewSystemA")}, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.TimeoutExpired) as error:
        sys.exit(str(error))
