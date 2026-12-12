"""Inference-only Depth Anything 3 (any-view depth + camera pose).

Trimmed from depth_anything_3.model.da3.DepthAnything3Net: no Gaussian head, no
ray-pose branch, no pose conditioning, no config framework. See README.md.
"""

from __future__ import annotations

import json
import struct
from pathlib import Path

import torch
import torch.nn as nn

from app.vendor.da3.cam_dec import CameraDec
from app.vendor.da3.dinov2.dinov2 import DinoV2
from app.vendor.da3.dualdpt import DualDPT
from app.vendor.da3.transform import pose_encoding_to_extri_intri

PATCH = 14

# Values from each checkpoint's config.json on Hugging Face.
CONFIGS = {
    "small": {"name": "vits", "dim": 384, "features": 64, "out_channels": [48, 96, 192, 384]},
    "base": {"name": "vitb", "dim": 768, "features": 128, "out_channels": [96, 192, 384, 768]},
}


DTYPES = {"F32": torch.float32, "F16": torch.float16, "I64": torch.int64}


def read_safetensors(path: Path) -> dict[str, torch.Tensor]:
    """The safetensors format is an 8-byte length, a JSON header and raw tensor
    bytes. Reading it here saves a dependency; nothing in the file is executed."""
    raw = bytearray(path.read_bytes())
    (header_len,) = struct.unpack("<Q", raw[:8])
    header = json.loads(raw[8 : 8 + header_len])
    data = memoryview(raw)[8 + header_len :]
    out = {}
    for name, info in header.items():
        if name == "__metadata__":
            continue
        start, end = info["data_offsets"]
        out[name] = torch.frombuffer(data[start:end], dtype=DTYPES[info["dtype"]]).reshape(info["shape"])
    return out


class DepthAnything3(nn.Module):
    def __init__(self, size: str = "small") -> None:
        super().__init__()
        c = CONFIGS[size]
        self.backbone = DinoV2(
            name=c["name"], out_layers=[5, 7, 9, 11], alt_start=4, qknorm_start=4, rope_start=4, cat_token=True
        )
        self.head = DualDPT(
            dim_in=c["dim"] * 2, output_dim=2, features=c["features"], out_channels=c["out_channels"]
        )
        self.cam_dec = CameraDec(dim_in=c["dim"] * 2)

    @classmethod
    def from_file(cls, path: Path, size: str = "small") -> DepthAnything3:
        state = {k.removeprefix("model."): v for k, v in read_safetensors(path).items()}
        # In the checkpoint but not used here: pose conditioning and the ray head.
        state = {k: v for k, v in state.items() if not k.startswith("cam_enc.") and "_aux." not in k}
        net = cls(size)
        net.load_state_dict(state, strict=True)  # copies, so the file buffer is freed
        return net.eval()

    @torch.no_grad()
    def forward(self, x: torch.Tensor, ref_view_strategy: str = "first") -> dict[str, torch.Tensor]:
        """x: (1, N, 3, H, W), ImageNet-normalized. Returns per-view depth, conf,
        camera-to-world poses and intrinsics, all in one shared (unitless) scale."""
        h, w = x.shape[-2:]
        feats, _ = self.backbone(x, cam_token=None, export_feat_layers=[], ref_view_strategy=ref_view_strategy)
        feats = [tuple(t.float() for t in f) for f in feats]
        out = self.head(feats, h, w, patch_start_idx=0)
        c2w, k = pose_encoding_to_extri_intri(self.cam_dec(feats[-1][1]), (h, w))
        return {"depth": out["depth"], "conf": out["depth_conf"], "c2w": c2w, "k": k}
