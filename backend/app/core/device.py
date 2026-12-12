"""Pick the torch device for the vision models."""

from __future__ import annotations

from typing import Any


def pick_device(torch: Any, wanted: str = "auto") -> str:
    """`wanted` from VISION_DEVICE: auto | cpu | cuda | cuda:N | mps.
    auto = Apple GPU (mps), else NVIDIA GPU (cuda), else CPU."""
    if wanted != "auto":
        return wanted
    if torch.backends.mps.is_available():
        return "mps"
    if torch.cuda.is_available():
        return "cuda"
    return "cpu"
