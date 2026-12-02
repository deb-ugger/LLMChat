"""Rescore recorded text outputs without model calls or changing the original report."""
import argparse
import ast
import copy
import json
import re
import unicodedata
from pathlib import Path


SCORING_VERSION = "game-text-v2-dynamic-points"
POINT_SOURCE = re.compile(r"(\\V\[\d+\])ポイントを獲得[！!]次のレベルまであと(\d+)ポイント[。.]?")


def dynamic_point_amount(source, text):
    """Check the known variable-amount fixture independently of its surface regexes."""
    match = POINT_SOURCE.fullmatch(source)
    if not match:
        return None
    variable, remaining = match.groups()
    visible = unicodedata.normalize("NFKC", text)
    if visible.count(variable) != 1:
        return False
    visible = visible.replace(variable, "")
    # “下一级” names the next level and contributes no quantity to either clause.
    visible = re.sub(r"下[一1](?:个)?(?:等[级級]|[级級](?:别|別)?)", "", visible)
    numbers = re.findall(r"\d+|[零〇一二两三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾]+", visible)
    number_names = {"一": "1", "二": "2", "两": "2"}
    return [number_names.get(number, number) for number in numbers] == [remaining]


def score_translation(source, text, patterns):
    checks = [bool(re.search(pattern, text)) for pattern in patterns]
    amount = dynamic_point_amount(source, text)
    if amount is not None:
        checks.append(amount)
    return {"hits": sum(checks), "checks": len(checks), "scoringVersion": SCORING_VERSION,
            **({"dynamicPointAmount": amount} if amount is not None else {})}


def load_translations(path):
    # Read the old fixture literals without importing Pillow or executing fixture code.
    tree = ast.parse(path.read_text(encoding="utf-8-sig"))
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(isinstance(target, ast.Name) and target.id == "TRANSLATIONS"
                                               for target in node.targets):
            return ast.literal_eval(node.value)
    raise ValueError("TRANSLATIONS fixture list is missing")


def rescore_run(run, translations):
    result = copy.deepcopy(run)
    result["previousScore"] = {"hits": run["hits"], "checks": run["checks"],
                               "scoringVersion": run.get("scoringVersion", "legacy-regex")}
    result["scoringVersion"] = SCORING_VERSION
    for row in result["rows"]:
        row["previousScore"] = {key: row[key] for key in ("hits", "checks")}
        source, _reference, patterns = translations[row["case"] - 1]
        row.update(score_translation(source, row["output"], patterns))
    result["hits"] = sum(row["hits"] for row in result["rows"] if not row.get("error"))
    result["checks"] = sum(row["checks"] for row in result["rows"])
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True, help="Existing matrix runs.jsonl")
    parser.add_argument("--fixtures", type=Path, required=True, help="Existing fixtures.py")
    parser.add_argument("--output", type=Path, required=True, help="New directory for v2 results")
    args = parser.parse_args()
    translations = load_translations(args.fixtures)
    runs = [json.loads(line) for line in args.input.read_text(encoding="utf-8-sig").splitlines() if line.strip()]
    results = [rescore_run(run, translations) for run in runs if run["role"] == "translation"]
    changes = []
    for run in results:
        for row in run["rows"]:
            old = row["previousScore"]
            if old["hits"] == old["checks"] and row["hits"] != row["checks"]:
                changes.append({"model": run["model"], "backend": run["backend"], "label": run["label"],
                                "workers": run["workers"], "case": row["case"], "output": row["output"],
                                "previousScore": old, "newScore": {key: row[key] for key in ("hits", "checks")}})
    summary = {"scoringVersion": SCORING_VERSION, "sourceRuns": str(args.input.resolve()),
               "translationRuns": len(results), "previousFullMarksNowRejected": len(changes),
               "changes": changes, "note": "新版增加动态数量检查。旧记录和报告保留。分数表示检查命中数，语义质量仍需逐项复核。"}
    args.output.mkdir(parents=True, exist_ok=False)
    (args.output / "runs.jsonl").write_text("".join(json.dumps(run, ensure_ascii=False) + "\n" for run in results), encoding="utf-8")
    (args.output / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"{SCORING_VERSION}: {len(results)} archived runs, {len(changes)} formerly full-mark rows rejected")


if __name__ == "__main__":
    main()
