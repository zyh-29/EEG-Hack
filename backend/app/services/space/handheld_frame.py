"""Automatic (handheld) mode: keeping the space frame steady.

Without a calibration board, up, scale and floor are estimated from the scan
again every few seconds. Each estimate is a little different, so the room used
to tilt, grow and shrink. These helpers hold on to what is already known and
follow a change only when it is real. A tape-measured camera height, when the
user gives one, replaces the guessed scale.
"""

from __future__ import annotations

import numpy as np

SCALE_DEADBAND = 0.04  # smaller changes of an estimate from the same source are noise
SCALE_STEP = 0.15  # most a same-source estimate may move the scale per rebuild
UP_FOLLOW = 0.3  # share of a new surface-based up that is taken per rebuild
UP_JUMP_DEGREES = 12.0  # a different up from the surfaces must repeat before it is taken
MIN_CAMERA_HEIGHT = 0.15  # m above the floor; lower and the floor is probably not in view
TYPICAL_CAMERA_HEIGHT = 1.3  # m: a phone on a stand, a shelf or in a hand, when nobody measured
SOURCES = ("assumed", "objects", "measured")  # worst to best


def steady_scale(previous: float | None, previous_source: str | None, target: float, source: str) -> float:
    """Next scale. A better source is taken at once; from the same source,
    small changes are ignored and big ones eased in; a worse source never
    replaces a better one (the caller should not ask)."""
    if previous is None or previous_source != source:
        return target
    ratio = target / previous
    if abs(ratio - 1) < SCALE_DEADBAND:
        return previous
    return previous * float(np.clip(ratio, 1 - SCALE_STEP, 1 + SCALE_STEP))


def better(source: str, than: str | None) -> bool:
    return than is None or SOURCES.index(source) >= SOURCES.index(than)


def scale_from_height(height_m: float, camera_y: float, floor_y: float, scale: float) -> float | None:
    """Scale that puts a camera `height_m` above the floor.

    `camera_y` and `floor_y` are heights in the upright frame built with the
    provisional `scale`. None when the camera isn't clearly above the floor."""
    above = camera_y - floor_y
    if height_m <= 0 or above < MIN_CAMERA_HEIGHT:
        return None
    return scale * height_m / above


class SteadyUp:
    """Which way is up, kept between rebuilds.

    A surface-based estimate is followed gently. The cameras' own up axis
    (used when no surface is clear) is tilted by however much the phones look
    down, so it is only used before any surface was found. A very different
    surface-based up is taken only once it is seen twice in a row."""

    def __init__(self) -> None:
        self.up: np.ndarray | None = None
        self._pending: np.ndarray | None = None

    def update(self, estimate: np.ndarray, from_surface: bool) -> np.ndarray:
        estimate = estimate / np.linalg.norm(estimate)
        if self.up is None:
            if from_surface:
                self.up = estimate
            return estimate
        if not from_surface:
            return self.up
        if _degrees(estimate, self.up) > UP_JUMP_DEGREES:
            if self._pending is not None and _degrees(estimate, self._pending) < UP_JUMP_DEGREES / 2:
                self.up, self._pending = estimate, None
            else:
                self._pending = estimate
            return self.up
        self._pending = None
        blended = (1 - UP_FOLLOW) * self.up + UP_FOLLOW * estimate
        self.up = blended / np.linalg.norm(blended)
        return self.up

    def clear(self) -> None:
        self.up = self._pending = None


def _degrees(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.degrees(np.arccos(np.clip(a @ b, -1.0, 1.0))))


# --- why a camera isn't in the model ---------------------------------------------------
DARK = 35  # mean grey level (0-255) under which features are too faint to match
BLURRY = 25.0  # variance of the Laplacian at network size, as the mapper's MIN_SHARPNESS
CHECK_SIDE = 504  # px: judged at about the size the network sees


def unplaced_hint(image, alignment_error: float | None, max_alignment: float, others: int) -> str:
    """One line on why a camera couldn't be placed, and what to do about it.
    `image` is its latest picture (PIL); `others`: how many other cameras send."""
    gray = image.convert("L")
    if max(gray.size) > CHECK_SIDE:
        gray = gray.resize((round(gray.width * CHECK_SIDE / max(gray.size)), round(gray.height * CHECK_SIDE / max(gray.size))))
    g = np.asarray(gray, np.float32)
    if g.mean() < DARK:
        return "Too dark to match. Add light, or point it at a lit part of the room."
    lap = g[:-2, 1:-1] + g[2:, 1:-1] + g[1:-1, :-2] + g[1:-1, 2:] - 4 * g[1:-1, 1:-1]
    if lap.var() < BLURRY:
        return "Picture is blurry or plain. Hold it still, clean the lens, or show it more than a bare wall."
    if alignment_error is not None and alignment_error > max_alignment:
        return "Its view doesn't fit the model. Turn it so it shares more of the room with the others."
    if others:
        return "Not matched yet. Point it at something the other cameras also see."
    return "Not matched yet. Point it back at the part already in the model."
