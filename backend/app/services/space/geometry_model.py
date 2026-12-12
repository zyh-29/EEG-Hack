"""Depth Anything 3 (Small): several views in, depth + camera poses out.

This is the "Autopilot" part: one network looks at every camera at once and
returns a depth map for each, plus where each camera stands relative to the
others. Runs locally on the Apple GPU (MPS), CUDA or CPU. The only network
access is the one-time weight download (137 MB, checksum-verified).
"""

from __future__ import annotations

import hashlib
import logging
import threading
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

from app.services.space.geometry import depth_edges, unproject

logger = logging.getLogger(__name__)

WEIGHTS_URL = (
    "https://huggingface.co/depth-anything/DA3-SMALL/resolve/"
    "e08cab65ca0ec38e7826075418411ab90cab4da3/model.safetensors"
)
WEIGHTS_SHA256 = "364492e38a3a06d221ac75da7f6621ada3f2361cd24fde11ba79091e9f40efcf"
WEIGHTS_FILE = "da3-small.safetensors"

PATCH = 14
LONG_SIDE = 504  # what the model was trained around
MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)


@dataclass
class View:
    """One camera image with its estimated geometry."""

    image: np.ndarray  # (H, W, 3) uint8, at network resolution
    depth: np.ndarray  # (H, W)
    conf: np.ndarray  # (H, W), higher is better
    k: np.ndarray  # 3x3 intrinsics for this resolution
    c2w: np.ndarray  # 4x4
    blocked: np.ndarray | None = None  # pixels to leave out of the map (people)
    _cache: dict[str, Any] = field(default_factory=dict, repr=False)  # depends on the image only
    _solid: np.ndarray | None = field(default=None, repr=False)

    @staticmethod
    def of_image(image: Image.Image) -> View:
        """Only the picture, no geometry yet (for feature lookups)."""
        a = np.asarray(image.convert("RGB").resize(fit_size(*image.size), Image.Resampling.BICUBIC))
        return View(a, np.zeros(a.shape[:2]), np.zeros(a.shape[:2]), np.eye(3), np.eye(4))

    def points(self) -> np.ndarray:
        return unproject(self.depth, self.k, self.c2w)

    def gray(self) -> np.ndarray:
        if "gray" not in self._cache:
            self._cache["gray"] = (self.image @ np.array([0.299, 0.587, 0.114])).astype(np.uint8)
        return self._cache["gray"]

    def keypoints(self) -> tuple[np.ndarray, np.ndarray | None]:
        """SIFT features; cached, they depend only on the image."""
        if "sift" not in self._cache:
            import cv2

            kps, desc = cv2.SIFT_create(1500).detectAndCompute(self.gray(), None)
            self._cache["sift"] = (np.array([k.pt for k in kps]).reshape(-1, 2), desc)
        return self._cache["sift"]

    def solid(self) -> np.ndarray:
        """Pixels good enough for the map: confident, not on a depth edge, no people."""
        if self._solid is None:
            ok = (self.conf >= np.percentile(self.conf, 15)) & (self.depth > 1e-6) & ~depth_edges(self.depth)
            self._solid = ok if self.blocked is None else ok & ~self.blocked
        return self._solid

    def sharpness(self) -> float:
        """Variance of the Laplacian; low means motion blur or a featureless view."""
        if "sharp" not in self._cache:
            g = self.gray().astype(np.float32)
            lap = g[:-2, 1:-1] + g[2:, 1:-1] + g[1:-1, :-2] + g[1:-1, 2:] - 4 * g[1:-1, 1:-1]
            self._cache["sharp"] = float(lap.var())
        return self._cache["sharp"]

    def blocked_share(self) -> float:
        return float(self.blocked.mean()) if self.blocked is not None else 0.0

    def moved(self, c2w: np.ndarray, scale: float = 1.0) -> View:
        """Same view in another frame (depth scales with the frame)."""
        return View(self.image, self.depth * scale, self.conf, self.k, c2w, self.blocked, self._cache)


def fit_size(width: int, height: int, long_side: int = LONG_SIDE) -> tuple[int, int]:
    s = long_side / max(width, height)
    return max(PATCH, round(width * s / PATCH) * PATCH), max(PATCH, round(height * s / PATCH) * PATCH)


class GeometryModel:
    def __init__(self, models_dir: Path, device: str = "auto", weights: Path | None = None) -> None:
        self.path = weights or models_dir / WEIGHTS_FILE
        self.wanted_device = device
        self.status = "not_loaded"  # not_loaded | downloading | loading | ready | error
        self.error: str | None = None
        self._net: Any = None
        self._lock = threading.Lock()

    def load(self) -> None:
        with self._lock:
            if self._net is not None or self.status == "error":
                return
            try:
                import torch

                from app.vendor.da3.net import DepthAnything3

                if not self.path.exists():
                    self.status = "downloading"
                    download(WEIGHTS_URL, self.path, WEIGHTS_SHA256)
                self.status = "loading"
                device = self.wanted_device
                if device == "auto":
                    mps, cuda = torch.backends.mps.is_available(), torch.cuda.is_available()
                    device = "mps" if mps else "cuda" if cuda else "cpu"
                self._torch, self.device = torch, device
                self._net = DepthAnything3.from_file(self.path).to(device)
                self.status = "ready"
                logger.info("3D geometry model ready on %s", device)
            except Exception as exc:
                logger.exception("3D geometry model unavailable")
                self.status, self.error = "error", f"3D model could not be loaded: {exc}"

    def infer(self, images: list[Image.Image]) -> list[View]:
        """All views are solved together, in one frame with the first as reference."""
        if self._net is None:
            raise RuntimeError(self.error or "3D model is not loaded")
        sizes = [fit_size(*im.size) for im in images]
        # One batch needs one shape. Same-shape cameras (the usual case) are used
        # whole; mixed portrait/landscape views are padded, never cropped.
        w, h = max(s[0] for s in sizes), max(s[1] for s in sizes)
        batch = np.zeros((len(images), 3, h, w), np.float32)
        small, offsets = [], []
        for i, (im, (iw, ih)) in enumerate(zip(images, sizes, strict=True)):
            a = np.asarray(im.convert("RGB").resize((iw, ih), Image.Resampling.BICUBIC))
            x0, y0 = (w - iw) // 2, (h - ih) // 2
            batch[i, :, y0 : y0 + ih, x0 : x0 + iw] = ((a.astype(np.float32) / 255 - MEAN) / STD).transpose(2, 0, 1)
            small.append(a)
            offsets.append((x0, y0))
        with self._lock:
            out = self._net(self._torch.from_numpy(batch)[None].to(self.device))
            out = {name: t[0].float().cpu().numpy() for name, t in out.items()}
        views = []
        for i, (a, (x0, y0)) in enumerate(zip(small, offsets, strict=True)):
            ih, iw = a.shape[:2]
            k = out["k"][i].astype(np.float64).copy()
            k[0, 2] -= x0
            k[1, 2] -= y0
            c2w = np.eye(4)
            c2w[:3] = out["c2w"][i][:3]
            box = np.s_[y0 : y0 + ih, x0 : x0 + iw]
            views.append(View(a, out["depth"][i][box].astype(np.float64), out["conf"][i][box], k, c2w))
        return views


def download(url: str, path: Path, sha256: str) -> None:
    """Fetch to a temp file, verify, then move into place."""
    logger.info("Downloading 3D geometry model (137 MB) to %s", path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".part")
    digest = hashlib.sha256()
    with urllib.request.urlopen(url, timeout=60) as res, tmp.open("wb") as f:
        while chunk := res.read(1 << 20):
            f.write(chunk)
            digest.update(chunk)
    if digest.hexdigest() != sha256:
        tmp.unlink(missing_ok=True)
        raise RuntimeError("downloaded weights failed the checksum")
    tmp.rename(path)
