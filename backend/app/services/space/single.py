"""A single rectified view in camera coordinates, with no metric scale or pose fusion."""
import asyncio

import cv2
import numpy as np
from PIL import Image

from app.services.space.calibration import resize_k
from app.services.space.geometry import unproject
from app.services.space.mapper import Surface, people_mask
from app.services.space.rig import checked_lens
from app.services.space.space_service import _people_boxes, pack_surface


def rectify(camera, lens):
    k, distortion = checked_lens(camera, lens)
    frame = cv2.imdecode(np.frombuffer(camera.image.data, np.uint8), cv2.IMREAD_COLOR)
    if frame is None:
        raise ValueError("Cannot decode this frame.")
    h, w = frame.shape[:2]
    # Crop invalid borders and shift the principal point by the same amount.
    new_k, (x, y, width, height) = cv2.getOptimalNewCameraMatrix(k, distortion, (w, h), 0)
    if min(width, height) < 64:
        raise ValueError("Invalid lens crop. Repeat calibration.")
    corrected = cv2.undistort(frame, k, distortion, None, new_k)[y:y+height, x:x+width]
    new_k[:2, 2] -= (x, y)
    jpeg = cv2.imencode(".jpg", corrected, [cv2.IMWRITE_JPEG_QUALITY, 95])[1].tobytes()
    return Image.fromarray(cv2.cvtColor(corrected, cv2.COLOR_BGR2RGB)), new_k, jpeg


def mesh(view, k, size, people):
    z = view.depth
    h, w = z.shape
    valid = np.isfinite(z) & (z > 1e-6) & np.isfinite(view.conf)
    valid &= ~people_mask(z.shape, people)
    if not valid.any():
        raise ValueError("No visible surface. Aim at a well-lit static scene.")
    valid &= view.conf >= np.percentile(view.conf[valid], 10)
    depth = np.where(valid, z, 0) / np.median(z[valid])
    # Each refresh replaces the last surface. Never interpret DA3 poses as motion.
    rays = resize_k(k, size, (w, h), network=True)
    xyz = unproject(depth, rays, np.diag([1, -1, -1, 1]))
    a = np.arange(h*w).reshape(h, w)[:-1, :-1].ravel()
    faces = np.vstack([np.column_stack((a, a+w, a+1)), np.column_stack((a+1, a+w, a+w+1))])
    faces = faces[valid.ravel()[faces].all(axis=1)]
    # Don't stretch triangles across a foreground silhouette.
    depths = depth.ravel()[faces]
    faces = faces[depths.max(axis=1) <= 1.08 * depths.min(axis=1)]
    if not len(faces):
        raise ValueError("No connected surface. Check lighting and focus.")
    used, indices = np.unique(faces.ravel(), return_inverse=True)
    return Surface(xyz.reshape(-1, 3)[used], view.image.reshape(-1, 3)[used], indices.reshape(-1, 3))


async def reconstruct(space, camera, profile):
    image, k, jpeg = await asyncio.to_thread(rectify, camera, profile)
    for part in (space.model, space.vision):
        if part.status == "not_loaded":
            await asyncio.to_thread(part.load)
    if space.model.status != "ready" or space.vision.status != "ready":
        raise ValueError("Depth model or object detector unavailable. Check server readiness.")
    people = _people_boxes(await space.vision.detect_objects(jpeg))

    def solve():
        view, = space.model.infer([image])
        return pack_surface(mesh(view, k, image.size, people))

    return await asyncio.to_thread(solve)
