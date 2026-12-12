"""What things look like: their main color, and a picture of the side that shows.

Taken from the camera pictures through each thing's outline. Kept in memory with
the live model and never stored. Documents and anything touching a person get no
picture."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from app.services.space.geometry import project
from app.services.space.geometry_model import View

TOP_PAINTED = {"book", "notebook", "keyboard", "tablet", "remote control", "wallet"}  # lie flat, seen from above
FRONT_PAINTED = {"monitor"}  # a flat front, seen from anywhere
PAINT_LONG = 320  # px
MIN_PAINT_AREA = 45**2  # camera pixels; smaller only gives mush
MIN_PIXELS = 30


@dataclass
class Paint:
    image: np.ndarray  # RGB; x to the right of the thing, y toward its front (top) or down (front)
    face: str  # top | front
    score: float


def main_color(picture: np.ndarray, mask: np.ndarray) -> np.ndarray | None:
    """The color covering most of a thing (RGB 0-255), not an average of its colors."""
    import cv2

    inner = cv2.erode(mask.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    pixels = picture[inner if inner.sum() >= MIN_PIXELS else mask]
    if len(pixels) < MIN_PIXELS:
        return None
    if len(pixels) > 2500:
        pixels = pixels[np.linspace(0, len(pixels) - 1, 2500).astype(int)]
    lab = cv2.cvtColor(pixels[None].astype(np.uint8), cv2.COLOR_RGB2LAB)[0].astype(np.float32)
    cv2.setRNGSeed(1)
    _, label, _ = cv2.kmeans(lab, 3, None, (3, 12, 1.0), 1, cv2.KMEANS_PP_CENTERS)
    biggest = np.bincount(label[:, 0], minlength=3).argmax()
    return np.median(pixels[label[:, 0] == biggest], axis=0).astype(float)


def paint_top(picture: np.ndarray, mask: np.ndarray, view: View, position, size, yaw, color) -> Paint | None:
    """The picture of a flat thing's top, straightened as if seen from above."""
    c, s = np.cos(yaw), np.sin(yaw)
    right, front = np.array([c, 0.0, -s]) * size[0] / 2, np.array([s, 0.0, c]) * size[2] / 2
    middle = np.asarray(position) + [0, size[1], 0]
    corners = np.array([middle - right - front, middle + right - front, middle + right + front, middle - right + front])
    u, v, z = project(corners, view.k, view.c2w)
    if np.any(z <= 0):
        return None
    h, w = view.depth.shape
    quad = np.stack([u / w * picture.shape[1], v / h * picture.shape[0]], -1)
    return _straighten(picture, mask, quad, (size[0], size[2]), "top", color)


def paint_front(picture: np.ndarray, mask: np.ndarray, color) -> Paint | None:
    """A screen's picture: its outline has to be a clean four-cornered shape."""
    import cv2

    shapes, _ = cv2.findContours(mask.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not shapes:
        return None
    shape = cv2.convexHull(max(shapes, key=cv2.contourArea))
    for slack in (0.02, 0.04, 0.06, 0.08):
        quad = cv2.approxPolyDP(shape, slack * cv2.arcLength(shape, True), True)[:, 0].astype(float)
        if len(quad) == 4:
            break
    else:
        return None
    filled = cv2.fillConvexPoly(np.zeros(mask.shape, np.uint8), quad.round().astype(np.int32), 1) > 0
    if (filled & mask).sum() < 0.88 * (filled | mask).sum():
        return None  # cut off, or something stands in front
    total, diff = quad.sum(1), quad[:, 0] - quad[:, 1]
    quad = quad[[total.argmin(), diff.argmax(), total.argmax(), diff.argmin()]]
    wide = (np.linalg.norm(quad[1] - quad[0]) + np.linalg.norm(quad[2] - quad[3])) / 2
    tall = (np.linalg.norm(quad[3] - quad[0]) + np.linalg.norm(quad[2] - quad[1])) / 2
    return _straighten(picture, mask, quad, (wide, tall), "front", color)


def _straighten(picture, mask, quad, aspect, face, color) -> Paint | None:
    import cv2

    area = float(cv2.contourArea(quad.astype(np.float32)))
    if area < MIN_PAINT_AREA:
        return None
    scale = min(PAINT_LONG / max(aspect), 2.0 * np.sqrt(area / (aspect[0] * aspect[1])))
    w, h = (max(8, round(a * scale)) for a in aspect)
    to = np.array([[0, 0], [w, 0], [w, h], [0, h]], np.float32)
    m = cv2.getPerspectiveTransform(quad.astype(np.float32), to)
    image = cv2.warpPerspective(picture, m, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    known = cv2.warpPerspective(mask.astype(np.uint8), m, (w, h), flags=cv2.INTER_NEAREST) > 0
    share = float(known.mean())
    if share < 0.6:
        return None  # mostly hidden, or its place is off
    if share < 1:  # what lies on it, or beside it, must not be printed on it
        missing = cv2.dilate((~known).astype(np.uint8), np.ones((3, 3), np.uint8))
        plain = np.zeros_like(image) + (np.median(image[known], axis=0) if color is None else color).astype(np.uint8)
        soft = cv2.GaussianBlur(missing.astype(np.float32), (0, 0), 1.5)[..., None]
        image = (image * (1 - soft) + plain * soft).astype(np.uint8)
    return Paint(image, face, area * share**2)


def encode(image: np.ndarray) -> bytes:
    import cv2

    return cv2.imencode(".jpg", cv2.cvtColor(image, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 88])[1].tobytes()


def surface_color(points: np.ndarray, colors: np.ndarray, keep: np.ndarray) -> np.ndarray | None:
    """Main color of part of the scan (a tabletop, the floor)."""
    return None if keep.sum() < MIN_PIXELS else np.median(colors[keep], axis=0).astype(float)


def hex_color(color: np.ndarray | None) -> str | None:
    return None if color is None else "#" + "".join(f"{int(np.clip(round(c), 0, 255)):02x}" for c in color)
