"""Geometry and protected pixels for mosaic redraw regions."""
import numpy as np
from PIL import Image


def mosaic_region_boxes(original, regions):
    boxes = [region["box"] for region in regions]
    if not boxes:
        raise ValueError("去码蒙版没有覆盖可编辑像素")
    for left, top, right, bottom in boxes:
        if not (0 <= left < right <= original.width and 0 <= top < bottom <= original.height):
            raise ValueError("请检查去码蒙版坐标")
    return boxes


def mosaic_mask_margin(boxes, *, illustrious=False):
    span = max(min(right - left, bottom - top) for left, top, right, bottom in boxes)
    grow = max(2, min(6, round(span * .05)))
    if illustrious:
        feather = max(8, min(32, round(span * .16)))
        # Finish compositing before the latent mask boundary can affect the patch.
        return grow, feather, grow + feather + max(12, feather)
    feather = max(3, min(10, round(span * .08)))
    return grow, feather, grow + feather + 2


def mosaic_region_groups(original, regions, *, illustrious=False):
    boxes = mosaic_region_boxes(original, regions)
    _, _, margin = mosaic_mask_margin(boxes, illustrious=illustrious)
    parents = list(range(len(boxes)))

    def root(index):
        while parents[index] != index:
            parents[index] = parents[parents[index]]
            index = parents[index]
        return index

    ordered = sorted(range(len(boxes)), key=lambda index: tuple(boxes[index]))
    for position, index in enumerate(ordered):
        left, top, right, bottom = boxes[index]
        for other in ordered[position + 1:]:
            x, y, r, b = boxes[other]
            if x > right + 2 * margin:
                break
            if y <= bottom + 2 * margin and b >= top - 2 * margin:
                parents[root(other)] = root(index)
    grouped = {}
    for index in ordered:
        grouped.setdefault(root(index), []).append(regions[index])
    return list(grouped.values())


def mosaic_redraw_area(original, regions, protected, preserve_edges=False, allow_empty=False, *, illustrious=False, strict_mask=False):
    from scipy import ndimage

    boxes = mosaic_region_boxes(original, regions)

    left = min(box[0] for box in boxes)
    top = min(box[1] for box in boxes)
    right = max(box[2] for box in boxes)
    bottom = max(box[3] for box in boxes)
    grow, feather, expansion = mosaic_mask_margin(boxes, illustrious=illustrious)
    padding = expansion + max(48, round(max(right - left, bottom - top) * .25))
    bounds = (max(0, left - padding), max(0, top - padding),
              min(original.width, right + padding), min(original.height, bottom + padding))
    crop = original.crop(bounds)
    alpha = np.asarray(crop.getchannel("A"))
    editable = alpha > 0
    user_mask = np.zeros(alpha.shape, dtype=bool)
    x0, y0, x1, y1 = bounds
    for left, top, right, bottom in boxes:
        user_mask[top - y0:bottom - y0, left - x0:right - x0] = True
    for left, top, right, bottom in protected:
        left, top = max(left, x0), max(top, y0)
        right, bottom = min(right, x1), min(bottom, y1)
        if left < right and top < bottom:
            editable[top - y0:bottom - y0, left - x0:right - x0] = False

    core = user_mask & editable
    if not core.any():
        if allow_empty:
            return None
        raise ValueError("去码蒙版没有覆盖可编辑像素")
    if strict_mask:
        # Feather inward so neither sampling nor compositing crosses the user's boxes.
        inward = np.clip(ndimage.distance_transform_edt(core) / 2, 0, 1)
        blend = inward * inward * (3 - 2 * inward)
        samples = np.zeros_like(core)
        return bounds, crop, core, Image.fromarray(np.rint(blend * 255).astype(np.uint8)), samples
    distance = ndimage.distance_transform_edt(~core)
    generation = editable & (distance <= expansion)
    blend = np.clip(1 - (distance - grow) / feather, 0, 1)
    blend = blend * blend * (3 - 2 * blend)
    if preserve_edges and ((distance > grow) & (distance < grow + feather) & editable).any():
        rgb = ndimage.gaussian_filter(np.asarray(crop.convert("RGB"), dtype=np.float32), (.8, .8, 0))
        strength = np.hypot(ndimage.sobel(rgb, axis=0), ndimage.sobel(rgb, axis=1)).max(axis=2) / 8
        edges = np.clip((strength - 4) / 14, 0, 1)
        edges = ndimage.gaussian_filter(ndimage.maximum_filter(edges, size=3), .8)
        ramp = np.clip((distance - grow) / feather, 0, 1)
        # Keep clean contours in the transition band, with a smooth return to the original blend.
        blend *= 1 - .7 * edges * (4 * ramp * (1 - ramp)) ** 2
    blend[~editable] = 0
    # Sample intact, nearly opaque pixels within the generated border.
    samples = generation & (alpha >= 224) & (distance >= grow + feather) & (distance <= expansion)
    return bounds, crop, generation, Image.fromarray(np.rint(blend * 255).astype(np.uint8)), samples
