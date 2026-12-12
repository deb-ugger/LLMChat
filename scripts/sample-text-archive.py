"""Sample completed, unreviewed variants from an offline text benchmark archive."""
import argparse
import hashlib
import json
from pathlib import Path
import sys


def sample(rows, per_group, seed):
    if not isinstance(rows, list) or not rows:
        raise ValueError("请提供完整的正文样本数组")
    if per_group < 1:
        raise ValueError("每组抽检数须为正整数")
    seen, groups = set(), {}
    reviewed = unfinished = 0
    for row in rows:
        for variant in row["variants"]:
            key = variant["id"]
            if key in seen:
                raise ValueError(f"场景 ID 重复：{key}")
            seen.add(key)
            if variant["status"] != "completed":
                unfinished += 1
                continue
            if any(a["stage"] == "review" for a in variant["attempts"]):
                reviewed += 1
                continue
            if not variant.get("finalTranslation", "").strip():
                raise ValueError(f"已完成场景缺少译文：{key}")
            scene = variant.get("scene") or {}
            group = (scene.get("file") or row.get("file") or "", scene.get("slot") or "")
            groups.setdefault(group, []).append(dict(
                id=key, source=row["source"], translation=variant["finalTranslation"],
                scene=scene, context=row.get("context", []), errorCategory="", severity="", notes=""))

    def rank(item):
        return hashlib.sha256(f"{seed}\0{item['id']}".encode()).digest()

    strata = [dict(file=file, slot=slot, eligible=len(pool), samples=sorted(pool, key=rank)[:per_group])
              for (file, slot), pool in sorted(groups.items())]
    return dict(seed=seed, perGroup=per_group, unfinished=unfinished, reviewed=reviewed,
                eligible=sum(group["eligible"] for group in strata),
                sampled=sum(len(group["samples"]) for group in strata), groups=strata)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="按文件和场景类型抽检未送审的正文归档")
    parser.add_argument("archive", type=Path)
    parser.add_argument("--per-group", type=int, default=3)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()
    try:
        result = sample(json.loads(args.archive.read_text(encoding="utf-8-sig")), args.per_group, args.seed)
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
        parser.error(f"无法抽样：{exc}")
    sys.stdout.buffer.write((json.dumps(result, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
