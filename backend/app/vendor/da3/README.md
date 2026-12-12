# Vendored: Depth Anything 3 (inference only)

From the `depth-anything-3` 0.1.1 wheel (https://github.com/ByteDance-Seed/Depth-Anything-3),
Copyright (c) 2025 ByteDance Ltd. and/or its affiliates, Apache License 2.0 (see `LICENSE`).
The `dinov2/` files are Copyright (c) Meta Platforms, Inc., also Apache 2.0.

Vendored because the package pins numpy<2 and pulls in open3d, xformers, gradio and
others that this app doesn't need.

Changes: only the any-view depth + pose path is kept; imports were rewritten; addict,
omegaconf, einops and safetensors were replaced with plain Python/PyTorch; `net.py` is a trimmed replacement for `model/da3.py`.

Weights (downloaded on first use, not in git): `depth-anything/DA3-SMALL`, Apache 2.0.
