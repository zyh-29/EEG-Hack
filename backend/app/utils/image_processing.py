"""Image validation helpers (Pillow only, no heavy CV dependencies yet)."""

from __future__ import annotations

import io
from dataclasses import dataclass

from PIL import Image, UnidentifiedImageError

from app.core.errors import ImageTooLargeError, InvalidImageError

# Pillow format name -> (extension, MIME type)
SUPPORTED_FORMATS: dict[str, tuple[str, str]] = {
    "JPEG": ("jpg", "image/jpeg"),
    "PNG": ("png", "image/png"),
    "WEBP": ("webp", "image/webp"),
}
MAX_PIXELS = 50_000_000  # guards against decompression bombs


@dataclass(frozen=True)
class ValidatedImage:
    data: bytes
    format: str
    extension: str
    content_type: str
    width: int
    height: int


def validate_image(data: bytes, max_bytes: int) -> ValidatedImage:
    """Check size, decode the header, and verify the format is JPEG/PNG/WebP.

    The format is detected from the bytes, never trusted from the filename or
    the client-supplied content type.
    """
    if not data:
        raise InvalidImageError("The uploaded file is empty.")
    if len(data) > max_bytes:
        raise ImageTooLargeError(
            f"Image is {len(data) / 1_048_576:.1f} MB; the limit is {max_bytes // 1_048_576} MB."
        )
    try:
        with Image.open(io.BytesIO(data)) as img:
            fmt = (img.format or "").upper()
            width, height = img.size
            img.verify()  # detects truncated / corrupt files
    except (UnidentifiedImageError, OSError, SyntaxError) as exc:
        raise InvalidImageError("The uploaded file is not a readable image.") from exc
    except Image.DecompressionBombError as exc:
        raise InvalidImageError("Image dimensions are too large.") from exc

    if fmt not in SUPPORTED_FORMATS:
        raise InvalidImageError(
            f"Unsupported image format '{fmt or 'unknown'}'. Use JPEG, PNG or WebP."
        )
    if width <= 0 or height <= 0 or width * height > MAX_PIXELS:
        raise InvalidImageError("Image dimensions are invalid or too large.")

    extension, content_type = SUPPORTED_FORMATS[fmt]
    return ValidatedImage(data, fmt, extension, content_type, width, height)
