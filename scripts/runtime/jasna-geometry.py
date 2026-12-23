def overlap(a, b):
    intersection = max(0., min(a[2], b[2]) - max(a[0], b[0])) * max(0., min(a[3], b[3]) - max(a[1], b[1]))
    union = max(0., a[2] - a[0]) * max(0., a[3] - a[1]) + max(0., b[2] - b[0]) * max(0., b[3] - b[1]) - intersection
    return intersection / union if union else 0.

def suppress(rows, threshold=.7, class_aware=True, limit=32):
    selected = []
    for row in sorted(rows, key=lambda row: row["score"], reverse=True):
        if any((not class_aware or row["class"] == old["class"]) and overlap(row["box"], old["box"]) > threshold for old in selected):continue
        selected.append(row)
        if len(selected) == limit:break
    return selected

def combined_predictions(rows):
    return suppress([row for row in rows if row["maskNonempty"]], .5, False, 64)

def intersection_box(a, b):
    box = [max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])]
    return box if box[2] > box[0] and box[3] > box[1] else None
