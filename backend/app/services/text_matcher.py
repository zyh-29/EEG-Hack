"""Local meaning-based matching of search words to object names (CLIP text encoder).

Used only as a fallback after exact name/alias matching finds nothing, and only
when CLIP is clearly confident: raw text-to-text similarity is noisy
("earphones" sits closest to "phone"), so a match needs both a high absolute
similarity and a clear margin over the runner-up. Runs on CPU, no network calls
after the one-time weight download (~340 MB, shared with YOLO-World's copy).
"""

from __future__ import annotations

import logging
import threading
from functools import lru_cache

logger = logging.getLogger(__name__)

MIN_SIMILARITY = 0.90
MIN_MARGIN = 0.03


class TextMatcher:
    def __init__(self, model_name: str = "ViT-B/32") -> None:
        self.model_name = model_name
        self.status = "not_loaded"  # not_loaded | ready | error
        self._model = None
        self._lock = threading.Lock()

    def load(self) -> None:
        with self._lock:
            if self._model is not None:
                return
            try:
                import clip  # installed with requirements-vision.txt
                import torch

                # Share the copy YOLO-World already downloaded (same file).
                download_root = None
                try:
                    from ultralytics.utils import WEIGHTS_DIR

                    download_root = str(WEIGHTS_DIR / "clip")
                except Exception:
                    pass
                model, _ = clip.load(self.model_name, device="cpu", download_root=download_root)
                model.eval()
                self._clip, self._torch, self._model = clip, torch, model
                self.status = "ready"
                logger.info("CLIP text matcher ready (%s)", self.model_name)
            except Exception:
                self.status = "error"
                logger.exception("CLIP text matcher unavailable; search uses exact words only")

    @lru_cache(maxsize=2048)  # noqa: B019 - one instance per app
    def _embed(self, text: str):
        with self._torch.no_grad():
            vec = self._model.encode_text(self._clip.tokenize([text])).float()[0]
        return vec / vec.norm()

    def match(self, terms: list[str], vocabulary: list[str]) -> list[tuple[str, float]]:
        """Vocabulary entries that some term clearly means, best first."""
        vocab = list(dict.fromkeys(vocabulary))
        if self.status != "ready" or not terms or len(vocab) < 2:
            return []  # the margin test needs at least two distinct names
        with self._lock:
            names = self._torch.stack([self._embed(v) for v in vocab])
            best: dict[str, float] = {}
            for term in terms:
                sims = names @ self._embed(term)
                top = sims.topk(2)
                first, second = float(top.values[0]), float(top.values[1])
                if first >= MIN_SIMILARITY and first - second >= MIN_MARGIN:
                    name = vocab[int(top.indices[0])]
                    best[name] = max(best.get(name, 0.0), first)
        return sorted(best.items(), key=lambda kv: -kv[1])
