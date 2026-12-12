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
    blurring, the stored file) then sees the same, upright layout, so boxes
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


def preview_jpeg(image: ValidatedImage, people: list, max_width: int = 480, keep: list | None = None) -> bytes:
    """Small JPEG of the frame for the Cameras page, with people blurred
    (`keep` item boxes stay sharp, as in stored frames)."""
    blurred = blur_regions(image, people, keep=keep) if people else image
    with Image.open(io.BytesIO(blurred.data)) as src:
        img = src.convert("RGB")
        if img.width > max_width:
            img = img.resize((max_width, round(img.height * max_width / img.width)), Image.BILINEAR)
        out = io.BytesIO()
        img.save(out, format="JPEG", quality=75)
    return out.getvalue()


HEAD_SHARE = 0.5  # of a person's box, from the top: never sharp (seated people are mostly head)


def blur_regions(
    image: ValidatedImage, boxes: list, padding: float = 0.04, keep: list | None = None
) -> ValidatedImage:
    """Return a copy of `image` with each normalized box heavily blurred.

    Used to keep people out of stored frames. Boxes are padded a little so
    edges (hair, hands) are covered too. `keep` boxes (detected objects, e.g. a
    phone in someone's hand) stay sharp, since they are the evidence, except
    over the top of a person: parts of a face get mistaken for small items.
    Returns the original when there is nothing to blur.
    """
    if not boxes:
        return image
    from PIL import ImageFilter

    # No EXIF handling here: validate_image already made the pixels upright, and
    # the boxes come from those same pixels.
    with Image.open(io.BytesIO(image.data)) as src:
        img = src.convert("RGB")
    original = img.copy()
    w, h = img.size
    radius = max(12, int(max(w, h) * 0.03))
    heads = []
    for box in boxes:
        x1 = max(0, int((box.x - padding) * w))
        y1 = max(0, int((box.y - padding) * h))
        x2 = min(w, int((box.x + box.width + padding) * w))
        y2 = min(h, int((box.y + box.height + padding) * h))
        if x2 - x1 < 2 or y2 - y1 < 2:
            continue
        region = img.crop((x1, y1, x2, y2))
        # Pixelate, then blur: unrecoverable and still reads as "a person".
        small = region.resize((max(1, (x2 - x1) // 24), max(1, (y2 - y1) // 24)), Image.BILINEAR)
        region = small.resize(region.size, Image.NEAREST).filter(ImageFilter.GaussianBlur(radius))
        img.paste(region, (x1, y1))
        head = (x1, y1, x2, y1 + max(1, int((y2 - y1) * HEAD_SHARE)))
        heads.append((region.crop((0, 0, x2 - x1, head[3] - y1)), head))

    for box in keep or []:
        x1, y1 = max(0, int(box.x * w)), max(0, int(box.y * h))
        x2, y2 = min(w, int((box.x + box.width) * w)), min(h, int((box.y + box.height) * h))
        if x2 > x1 and y2 > y1:
            img.paste(original.crop((x1, y1, x2, y2)), (x1, y1))
    if keep:
        for blurred, head in heads:
            img.paste(blurred, head[:2])

    out = io.BytesIO()
    img.save(out, format="JPEG", quality=88)
    return ValidatedImage(
        data=out.getvalue(), format="JPEG", extension="jpg", content_type="image/jpeg",
        width=w, height=h,
    )
