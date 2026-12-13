"""Geometry helpers for normalized (0-1) bounding boxes."""

from __future__ import annotations

from app.schemas.observations import BoundingBox


def center(box: BoundingBox) -> tuple[float, float]:
    return box.x + box.width / 2, box.y + box.height / 2


def center_distance(a: BoundingBox, b: BoundingBox) -> float:
    (ax, ay), (bx, by) = center(a), center(b)
    return ((ax - bx) ** 2 + (ay - by) ** 2) ** 0.5


def iou(a: BoundingBox, b: BoundingBox) -> float:
    x1, y1 = max(a.x, b.x), max(a.y, b.y)
    x2 = min(a.x + a.width, b.x + b.width)
    y2 = min(a.y + a.height, b.y + b.height)
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    union = a.width * a.height + b.width * b.height - inter
    return inter / union if union > 0 else 0.0


def describe_position(box: BoundingBox) -> str:
    """Coarse, deterministic wording such as 'lower left of the frame'."""
    cx, cy = center(box)
    horizontal = "left" if cx < 1 / 3 else "right" if cx > 2 / 3 else "center"
    vertical = "upper" if cy < 1 / 3 else "lower" if cy > 2 / 3 else "middle"
    if horizontal == "center" and vertical == "middle":
        return "center of the frame"
    if horizontal == "center":
        return f"{vertical} center of the frame"
    if vertical == "middle":
        return f"{horizontal} side of the frame"
    return f"{vertical} {horizontal} of the frame"


def split_place(description: str | None) -> tuple[str | None, str | None]:
    """"Desk · lower left of the frame" -> ("Desk", "lower left of the frame").

    Either half may be missing: cameras without a place only store the position,
    and manual captures only the place."""
    parts = [p.strip() for p in (description or "").split(" · ") if p.strip()]
    position = parts.pop() if parts and parts[-1].endswith(" of the frame") else None
    return " · ".join(parts) or None, position


def nearest(name: str, box: BoundingBox, others: list[tuple[str, BoundingBox]], k: int = 2) -> list[str]:
    ranked = sorted(
        ((center_distance(box, other_box), other) for other, other_box in others if other != name),
        key=lambda t: t[0],
    )
    out: list[str] = []
    for dist, other in ranked:
        if dist > 0.45 or len(out) >= k:
            break
        if other not in out:
            out.append(other)
    return out


def containment(inner: BoundingBox, outer: BoundingBox) -> float:
    """Fraction of `inner`'s area that lies inside `outer` (0-1)."""
    ix = max(0.0, min(inner.x + inner.width, outer.x + outer.width) - max(inner.x, outer.x))
    iy = max(0.0, min(inner.y + inner.height, outer.y + outer.height) - max(inner.y, outer.y))
    area = inner.width * inner.height
    return (ix * iy) / area if area > 0 else 0.0
