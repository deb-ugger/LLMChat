"""Synthetic fixtures only. No classifier, dataset writes or temporary files."""
from io import BytesIO
from pathlib import Path
import runpy
from unittest.mock import patch

from PIL import Image

module = runpy.run_path(str(Path(__file__).with_name("audit-region-splits.py")))
fingerprint, compare = module["fingerprint"], module["compare"]
original = Image.new("RGB", (128, 128))
original.putdata([(x * 2, y * 2, (x + y) % 256) for y in range(128) for x in range(128)])
compressed = BytesIO()
original.resize((96, 96)).save(compressed, "JPEG", quality=80)
with Image.open(compressed) as image:
    derived = fingerprint(image)
samples = [
    ("A", "fit", fingerprint(original)), ("B", "fit", fingerprint(original)),
    ("C", "test", derived), ("D", "fit", fingerprint(Image.new("RGB", (128, 128), "white"))),
    ("E", "calibration", fingerprint(Image.new("RGB", (128, 128), "black"))),
]
pairs = list(compare(samples, 8, 8))
assert [(row["left"], row["right"]) for row in pairs] == [("A", "C"), ("B", "C")], pairs
assert not list(compare(samples, 8, 0))
thumb = samples[0][2][1]
boundary = [("original", "fit", (0, thumb)), ("changed", "test", (sum(1 << (16*i) for i in range(8)), thumb))]
assert len(list(compare(boundary, 8, 0))) == 1
assert not list(compare(boundary, 7, 0))
plan = '{"version":1,"id":"fixed","samples":{"A":"fit","B":"calibration","C":"test","D":"test"}}'
files = [Path(name + ".png") for name in ("A", "B", "C", "outside")]
with patch.object(Path, "read_text", return_value=plan), patch.object(Path, "iterdir", return_value=files), \
        patch.object(Path, "is_file", return_value=True), patch.object(Image, "open", side_effect=lambda _: original.copy()):
    report = module["audit"](Path("sample"), Path("split.json"), 8, 8, 1, pixels=True)
assert report["pixelComparison"] == {"identical": 3, "atLeast95Percent": 3, "differentSize": 0}
assert report["affected"] == {"fit": 1, "calibration": 1, "test": 1}
with patch.object(Image, "open", side_effect=[original.copy(), original.resize((32, 32))]):
    assert module["matching_fraction"]("a", "b") is None
with patch.object(Image, "open", side_effect=[original.copy(), Image.new("RGB", original.size, "black")]):
    assert module["matching_fraction"]("a", "b") < .01
assert report["checked"] == {"fit": 1, "calibration": 1, "test": 1}
assert report["candidateCount"] == 3 and len(report["candidates"]) == 1
assert report["missing"] == ["D"] and report["splitId"] == "fixed"
print("PASS resize, JPEG, same-split exclusion, color collisions and exact Hamming threshold")
