"""Report visually similar image pairs across a frozen classifier split, without modifying it."""
import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path
import sys

from PIL import Image, ImageChops, ImageStat
from region_classifier import flatten


def fingerprint(image):
    # The same alpha background as the classifier. Compare both gradient directions.
    rgb = flatten(image).resize((32, 32), Image.Resampling.LANCZOS)
    pixels = rgb.convert("L").resize((9, 9), Image.Resampling.BOX).load()
    bits = 0
    for y in range(8):
        for x in range(8):
            bits = (bits << 1) | (pixels[x, y] > pixels[x + 1, y])
            bits = (bits << 1) | (pixels[x, y] > pixels[x, y + 1])
    return bits, rgb


def compare(samples, distance, max_error):
    # With at most d bit differences, one of d+1 disjoint bands must match.
    boundaries = [i * 128 // (distance + 1) for i in range(distance + 2)]
    index = defaultdict(list)
    known = {}
    for sample, group, (bits, thumbnail) in samples:
        keys = [(start, (bits >> start) & ((1 << (end - start)) - 1))
                for start, end in zip(boundaries, boundaries[1:])]
        candidates = set()
        for key in keys:
            candidates.update(index[key])
            index[key].append(sample)
        for other in sorted(candidates):
            previous, previous_bits, previous_image = known[other]
            if group == previous:
                continue
            hamming = (bits ^ previous_bits).bit_count()
            if hamming > distance:
                continue
            channels = ImageStat.Stat(ImageChops.difference(thumbnail, previous_image)).mean
            error = sum(channels) / len(channels)
            if error <= max_error:
                yield dict(left=other, leftSplit=previous, right=sample, rightSplit=group,
                           hamming=hamming, meanAbsoluteError=round(error, 3))
        known[sample] = group, bits, thumbnail


def matching_fraction(left, right):
    with Image.open(left) as first, Image.open(right) as second:
        if first.size != second.size:
            return None
        diff = ImageChops.difference(first.convert("RGBA"), second.convert("RGBA"))
        changed = diff.getchannel(0)
        for channel in (1, 2, 3):
            changed = ImageChops.lighter(changed, diff.getchannel(channel))
        return changed.histogram()[0] / (first.width * first.height)


def audit(dataset, split, distance, max_error, limit, pixels=False):
    plan = json.loads(split.read_text(encoding="utf-8-sig"))
    owners = plan["samples"]
    if plan.get("version") != 1 or not isinstance(owners, dict) or not owners or not set(owners.values()) <= {"fit", "calibration", "test"}:
        raise ValueError("固定划分缺少有效的样本分区")
    files = {p.stem: p for p in (dataset / "images").iterdir() if p.is_file()}
    missing = sorted(owners.keys() - files.keys())
    checked = Counter()

    def samples():
        for sample in sorted(owners.keys() & files.keys()):
            with Image.open(files[sample]) as image:
                value = fingerprint(image)
            checked[owners[sample]] += 1
            yield sample, owners[sample], value

    pairs, count = [], 0
    affected = defaultdict(set)
    by_split = Counter()
    exact = similar = different_size = 0
    for pair in compare(samples(), distance, max_error):
        count += 1
        left, right = pair["left"], pair["right"]
        affected[owners[left]].add(left)
        affected[owners[right]].add(right)
        by_split["/".join(sorted((owners[left], owners[right])))] += 1
        if pixels:
            fraction = matching_fraction(files[left], files[right])
            pair["matchingPixelFraction"] = fraction
            if fraction is None:
                different_size += 1
            else:
                exact += fraction == 1
                similar += fraction >= .95
        if len(pairs) < limit:
            pairs.append(pair)
    if len(checked) < 2:
        raise ValueError("至少需要两个分区存在可读样本")
    report = dict(splitId=plan.get("id"), checked=checked, missing=missing, maxHamming=distance,
                  maxMeanAbsoluteError=max_error, candidateCount=count, candidates=pairs,
                  affected={name: len(affected[name]) for name in checked}, pairsBySplit=by_split)
    if pixels:
        report["pixelComparison"] = dict(identical=exact, atLeast95Percent=similar, differentSize=different_size)
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="只读检查训练、校准、测试集之间的相似图片，输出 JSON 候选供人工核对")
    parser.add_argument("dataset", type=Path, help="含 images 目录及 classifier-split.json 的数据集")
    parser.add_argument("--split-plan", type=Path, help="指定固定划分文件")
    parser.add_argument("--distance", type=int, default=8, help="128 位差异哈希最大汉明距离，默认 8")
    parser.add_argument("--max-error", type=float, default=8, help="缩略图 RGB 平均绝对误差上限，默认 8")
    parser.add_argument("--limit", type=int, default=200, help="最多列出多少对候选，仍统计全部命中")
    parser.add_argument("--pixels", action="store_true", help="对所有同尺寸候选逐像素核对 RGBA，统计完全一致及至少 95% 一致的图片对")
    args = parser.parse_args()
    if not 0 <= args.distance <= 127 or not 0 <= args.max_error <= 255 or args.limit < 1:
        parser.error("汉明距离须为 0 至 127，误差须为 0 至 255，明细上限须为正整数")
    try:
        result = audit(args.dataset, args.split_plan or args.dataset / "classifier-split.json",
                       args.distance, args.max_error, args.limit, args.pixels)
    except (OSError, ValueError, KeyError, TypeError) as exc:
        parser.error(f"无法检查固定划分：{exc}")
    sys.stdout.buffer.write((json.dumps(result, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
