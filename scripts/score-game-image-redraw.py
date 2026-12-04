"""Compare saved redraw PNGs from fixed inputs, without running inference.

Manifest paths are relative to the manifest. Each case has an id, a source PNG,
editable regions with id, box and expected text, and optional controls with id
and box. Boxes use exclusive right and bottom coordinates. Set changeRequired
to false on a region whose pixels may legitimately remain unchanged.

Each run has an id and results with caseId, output, elapsedMs, samplingCalls,
and optional observed text keyed by region id. Record independent OCR or manual
transcripts in observed, including an empty string when nothing could be read.
A result can specify failure instead of output. The first run is the baseline.
"""
import argparse
import hashlib
import io
import json
import math
import statistics
import unicodedata
from functools import reduce
from pathlib import Path

from PIL import Image, ImageChops


SCORING_VERSION = "game-image-redraw-rgba-v1"


def by_id(rows, field):
    indexed = {}
    for row in rows:
        key = row[field]
        if not isinstance(key, str) or not key.strip() or key in indexed:
            raise ValueError(f"Invalid or duplicate {field} {key!r}")
        indexed[key] = row
    return indexed


def png(path):
    contents = path.read_bytes()
    with Image.open(io.BytesIO(contents)) as image:
        if image.format != "PNG" or getattr(image, "n_frames", 1) != 1:
            raise ValueError(f"Expected a static PNG at {path}")
        return image.convert("RGBA"), hashlib.sha256(contents).hexdigest()


def box_mask(rows, size):
    mask = Image.new("L", size)
    for row in rows:
        box = tuple(row["box"])
        if len(box) != 4 or any(type(value) is not int for value in box):
            raise ValueError(f"Expected four integer coordinates for {row['id']}")
        left, top, right, bottom = box
        if not (0 <= left < right <= size[0] and 0 <= top < bottom <= size[1]):
            raise ValueError(f"Box outside image or empty for {row['id']} {box}")
        mask.paste(255, box)
    return mask


def normalize_text(text):
    # Layout whitespace is allowed. Character, punctuation and case differences count.
    return "".join(unicodedata.normalize("NFC", text).split())


def distance(expected, observed):
    row = list(range(len(observed) + 1))
    for index, a in enumerate(expected, 1):
        next_row = [index]
        for column, b in enumerate(observed, 1):
            next_row.append(min(row[column] + 1, next_row[-1] + 1, row[column - 1] + (a != b)))
        row = next_row
    return row[-1]


def prepare_case(case, directory):
    original, sha = png(directory / case["source"])
    if case.get("sourceSha256", sha) != sha:
        raise ValueError(f"Source PNG hash changed for {case['id']}")
    regions = by_id(case["regions"], "id")
    controls = by_id(case.get("controls", []), "id")
    for region in regions.values():
        if not normalize_text(region["expected"]) or type(region.get("changeRequired", True)) is not bool:
            raise ValueError(f"Invalid expected text or changeRequired for {region['id']}")
    allowed = box_mask(regions.values(), original.size)
    protected = box_mask(controls.values(), original.size)
    # Includes visual fixtures and target text, so changed annotations invalidate comparisons.
    selection = json.dumps({"regions": regions, "controls": controls}, ensure_ascii=False, sort_keys=True)
    info = {"caseId": case["id"], "source": case["source"], "sourceSha256": sha, "expectedTextRegions": len(regions),
            "selectionSha256": hashlib.sha256(selection.encode("utf-8")).hexdigest(), "dimensions": list(original.size)}
    return original, allowed, protected, regions, controls, info


def nonzero(image):
    return image.width * image.height - image.histogram()[0]


def score_text(region, observed):
    wanted = normalize_text(region["expected"])
    if observed is None:
        return {"expected": region["expected"], "observed": None,
                "textExact": None, "expectedCharacters": len(wanted), "editDistance": None}
    actual = normalize_text(observed)
    return {"expected": region["expected"], "observed": observed, "textExact": wanted == actual,
            "expectedCharacters": len(wanted), "editDistance": distance(wanted, actual)}


def score_result(case, row, directory):
    original, allowed, protected, regions, controls, info = case
    if row is None:
        return {**info, "status": "missing", "failure": "No result recorded"}
    elapsed = row.get("elapsedMs")
    calls = row.get("samplingCalls")
    if elapsed is not None and (type(elapsed) not in (int, float) or not math.isfinite(elapsed) or elapsed < 0):
        raise ValueError(f"Invalid elapsedMs for {info['caseId']}")
    if calls is not None and (type(calls) is not int or calls < 0):
        raise ValueError(f"Invalid samplingCalls for {info['caseId']}")
    info = {**info, "elapsedMs": elapsed, "samplingCalls": calls}
    if row.get("failure"):
        return {**info, "status": "failed", "failure": row["failure"]}
    if not row.get("output"):
        return {**info, "status": "missing", "failure": "No output PNG recorded"}
    info["output"] = row["output"]
    try:
        candidate, sha = png(directory / row["output"])
        if candidate.size != original.size:
            raise ValueError(f"Expected dimensions {original.size}, found {candidate.size}")
    except (OSError, ValueError) as error:
        return {**info, "status": "failed", "failure": str(error)}
    info["outputSha256"] = sha
    observed = row.get("observed", {})
    if any(key not in regions or not isinstance(value, str) for key, value in observed.items()):
        raise ValueError(f"Unknown region or invalid observed text for {info['caseId']}")

    # Compare all four channels, including RGB values behind fully transparent pixels.
    delta = reduce(ImageChops.lighter, ImageChops.difference(original, candidate).split())
    outside_pixels = nonzero(ImageChops.multiply(delta, ImageChops.invert(allowed)))
    protected_pixels = nonzero(ImageChops.multiply(delta, protected))
    scored_controls = [{"id": key, "box": control["box"], "changedPixels": nonzero(delta.crop(control["box"]))}
                       for key, control in controls.items()]
    scored_regions = [{"id": key, "box": region["box"], "changeRequired": region.get("changeRequired", True),
                       "changedPixels": nonzero(delta.crop(region["box"])), **score_text(region, observed.get(key))}
                      for key, region in regions.items()]
    scope_passes = outside_pixels == protected_pixels == 0 and all(
        row["changedPixels"] or not row["changeRequired"] for row in scored_regions)
    if not scope_passes or any(row["textExact"] is False for row in scored_regions):
        status = "failed"
    elif any(row["textExact"] is None for row in scored_regions):
        status = "unverified"
    else:
        status = "passed"
    return {**info, "status": status, "pixelScopePassed": scope_passes,
            "changedPixels": nonzero(delta), "outsideChangedPixels": outside_pixels,
            "protectedChangedPixels": protected_pixels, "controls": scored_controls, "regions": scored_regions}


def summary(rows):
    measured = [row["elapsedMs"] for row in rows if row.get("elapsedMs") is not None]
    calls = [row["samplingCalls"] for row in rows if row.get("samplingCalls") is not None]
    pixels = [row for row in rows if "outsideChangedPixels" in row]
    texts = [region for row in rows for region in row.get("regions", [])]
    checked = [row for row in texts if row["editDistance"] is not None]
    characters = sum(row["expectedCharacters"] for row in checked)
    return {"cases": len(rows), "outputs": len(pixels), "passed": sum(row["status"] == "passed" for row in rows),
            "scopePassed": sum(row["pixelScopePassed"] for row in pixels),
            "unverified": sum(row["status"] == "unverified" for row in rows),
            "outsideChangedPixels": sum(row["outsideChangedPixels"] for row in pixels),
            "protectedChangedPixels": sum(row["protectedChangedPixels"] for row in pixels),
            "textRegions": sum(row["expectedTextRegions"] for row in rows), "textRegionsChecked": len(checked),
            "textExact": sum(row["textExact"] for row in checked),
            "characterErrorRate": sum(row["editDistance"] for row in checked) / characters if characters else None,
            "elapsedCases": len(measured), "totalElapsedMs": sum(measured) if len(measured) == len(rows) else None,
            "medianElapsedMs": statistics.median(measured) if measured else None,
            "samplingCases": len(calls), "totalSamplingCalls": sum(calls) if len(calls) == len(rows) else None}


def compare(row, baseline):
    result = {}
    if "outputSha256" in row and "outputSha256" in baseline:
        old, new = baseline.get("elapsedMs"), row.get("elapsedMs")
        if old is not None and new is not None:
            result["elapsedDeltaMs"] = new - old
            result["speedup"] = old / new if new > 0 else None
        old, new = baseline.get("samplingCalls"), row.get("samplingCalls")
        if old is not None and new is not None:
            result["samplingCallsDelta"] = new - old
    return result


def score_manifest(manifest, directory):
    cases = {key: prepare_case(case, directory) for key, case in by_id(manifest["cases"], "id").items()}
    runs = by_id(manifest["runs"], "id")
    if not cases or not runs:
        raise ValueError("The manifest needs at least one case and one run")
    reports = []
    for key, run in runs.items():
        results = by_id(run["results"], "caseId")
        if unknown := results.keys() - cases.keys():
            raise ValueError(f"Unknown case in run {key} {', '.join(sorted(unknown))}")
        rows = [score_result(case, results.get(case_id), directory) for case_id, case in cases.items()]
        if reports:
            for row, baseline in zip(rows, reports[0]["results"]):
                row["comparisonToBaseline"] = compare(row, baseline)
        reports.append({"id": key, "summary": summary(rows), "results": rows})
    return {"scoringVersion": SCORING_VERSION, "baseline": reports[0]["id"], "runs": reports}


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--output", type=Path, help="Write a new JSON report")
    parser.add_argument("--require-pass", action="store_true", help="Return 1 if any result fails or remains unverified")
    args = parser.parse_args()
    try:
        data = json.loads(args.manifest.read_text(encoding="utf-8-sig"))
        report = score_manifest(data, args.manifest.parent)
        result = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
        if args.output:
            with args.output.open("x", encoding="utf-8") as output:
                output.write(result)
        else:
            print(result, end="")
    except (OSError, KeyError, TypeError, ValueError) as error:
        parser.exit(2, f"{error}\n")
    return int(args.require_pass and any(run["summary"]["passed"] != run["summary"]["cases"] for run in report["runs"]))


if __name__ == "__main__":
    raise SystemExit(main())
