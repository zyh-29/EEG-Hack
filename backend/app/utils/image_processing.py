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
    data, width, height = _apply_exif_orientation(data, fmt, width, height)
    return ValidatedImage(data, fmt, extension, content_type, width, height)


def _apply_exif_orientation(data: bytes, fmt: str, width: int, height: int) -> tuple[bytes, int, int]:
    """Bake EXIF rotation into the pixels (phone photos are often stored sideways
    with an orientation tag). Everything downstream (detector, thumbnails,
    the stored file) then sees the same, upright layout, so boxes
    line up. Images without a rotation tag are returned unchanged."""
    from PIL import ImageOps

    with Image.open(io.BytesIO(data)) as img:
        orientation = img.getexif().get(0x0112, 1)
        if orientation in (None, 1):
            return data, width, height
        upright = ImageOps.exif_transpose(img)
        if fmt == "JPEG" and upright.mode not in ("RGB", "L"):
            upright = upright.convert("RGB")
        out = io.BytesIO()
        upright.save(out, format=fmt, **({"quality": 92} if fmt == "JPEG" else {}))
        return out.getvalue(), upright.width, upright.height


def preview_jpeg(image: ValidatedImage, max_width: int = 480) -> bytes:
    """Small JPEG of the frame for the Cameras page and the live view."""
    with Image.open(io.BytesIO(image.data)) as src:
        img = src.convert("RGB")
        if img.width > max_width:
            img = img.resize((max_width, round(img.height * max_width / img.width)), Image.BILINEAR)
        out = io.BytesIO()
        img.save(out, format="JPEG", quality=75)
    return out.getvalue()
