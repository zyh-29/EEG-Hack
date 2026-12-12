"""Feed a CCTV / IP camera / USB webcam into Recall, 24/7.

Reads frames from any source OpenCV can open and posts about one per second
to the same /api/watch/frame endpoint the phone camera page uses, so the
frames go into the same memories and search. Reconnects automatically if the
stream drops or the backend restarts.

Examples (run from backend/, with the backend already running):

  # RTSP CCTV / NVR channel
  .venv/bin/python scripts/camera_feed.py --source "rtsp://user:pass@192.168.1.50:554/stream1" \
      --id cctv-garage --name "Garage CCTV" --location "Garage"

  # A phone running an "IP camera" app (MJPEG over HTTP)
  .venv/bin/python scripts/camera_feed.py --source http://192.168.1.23:8080/video \
      --id phone-kitchen --name "Kitchen phone" --location "Kitchen counter"

  # A USB webcam plugged into this computer (index 0, 1, ...)
  .venv/bin/python scripts/camera_feed.py --source 0 --id usb-desk --location "Desk"

Credentials in --source stay on this machine; they are never sent to Recall.

If Recall requires a login, set these in the environment first: RECALL_EMAIL,
RECALL_PASSWORD, SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY.
"""

from __future__ import annotations

import argparse
import logging
import os
import re
import signal
import sys
import time

import cv2  # installed with requirements-vision.txt
import requests

log = logging.getLogger("camera_feed")
running = True


def _stop(*_: object) -> None:
    global running
    running = False


def redact(source: str) -> str:
    """Hide user:password in stream URLs for logging."""
    return re.sub(r"//[^/@]+@", "//***@", source)


def open_source(source: str) -> cv2.VideoCapture:
    cap = cv2.VideoCapture(int(source) if source.isdigit() else source)
    cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)  # always read the newest frame, not a backlog
    return cap


LIVE_FRAME_SECONDS = 0.1  # ~10 frames/s for the live view while someone watches
LIVE_MAX_WIDTH = 640


def encode(frame, max_width: int, quality: int = 80) -> bytes:
    h, w = frame.shape[:2]
    if w > max_width:
        frame = cv2.resize(frame, (max_width, round(h * max_width / w)), interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, quality])
    if not ok:
        raise RuntimeError("JPEG encoding failed")
    return buf.tobytes()


class Login(requests.auth.AuthBase):
    """Signs in with a Recall account and renews the session before it runs out."""

    def __init__(self) -> None:
        self.email, self.password, self.url, self.key = (
            os.environ.get(n, "")
            for n in ("RECALL_EMAIL", "RECALL_PASSWORD", "SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY")
        )
        self.token = ""
        self.renew_at = 0.0

    def __call__(self, request):
        if self.email and time.monotonic() >= self.renew_at:
            res = requests.post(
                f"{self.url.rstrip('/')}/auth/v1/token?grant_type=password",
                json={"email": self.email, "password": self.password},
                headers={"apikey": self.key}, timeout=15,
            )
            res.raise_for_status()
            session = res.json()
            self.token = session["access_token"]
            self.renew_at = time.monotonic() + session["expires_in"] * 0.8
        if self.token:
            request.headers["Authorization"] = f"Bearer {self.token}"
        return request


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--source", required=True, help="RTSP/HTTP stream URL, video file, or webcam index")
    p.add_argument("--id", required=True, help="Camera ID, letters/digits/-/_ (e.g. cctv-garage)")
    p.add_argument("--name", help="Display name on the Cameras page")
    p.add_argument("--location", help="Where the camera points (used in answers)")
    p.add_argument("--api", default="http://127.0.0.1:8000", help="Recall backend URL")
    p.add_argument("--interval", type=float, default=1.0, help="Seconds between frames (default 1)")
    p.add_argument("--max-width", type=int, default=960)
    args = p.parse_args()

    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", args.id):
        p.error("--id may only contain letters, digits, - and _ (max 64)")

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)-7s %(message)s")
    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)

    url = f"{args.api.rstrip('/')}/api/watch/frame"
    live_url = f"{args.api.rstrip('/')}/api/watch/live-frame"
    form = {"device_id": args.id, "camera_name": args.name or "", "location_name": args.location or "", "camera_kind": "stream"}
    session = requests.Session()
    session.auth = Login()
    cap: cv2.VideoCapture | None = None
    backoff = 2.0
    last_phase = None
    watched = False

    log.info("Feeding %s -> %s as '%s'", redact(args.source), url, args.name or args.id)
    while running:
        started = time.monotonic()
        if cap is None or not cap.isOpened():
            cap = open_source(args.source)
            if not cap.isOpened():
                log.warning("Cannot open source; retrying in %.0fs", backoff)
                time.sleep(backoff)
                backoff = min(backoff * 2, 60)
                continue
            log.info("Source opened")
            backoff = 2.0

        # Drain buffered frames so we analyze "now", not seconds ago.
        for _ in range(4):
            cap.grab()
        ok, frame = cap.retrieve()
        if not ok or frame is None:
            log.warning("Stream returned no frame; reconnecting")
            cap.release()
            cap = None
            time.sleep(backoff)
            continue

        try:
            res = session.post(
                url, data=form, files={"image": ("frame.jpg", encode(frame, args.max_width), "image/jpeg")},
                timeout=30,
            )
            res.raise_for_status()
            body = res.json()
            if body.get("stored"):
                changes = ", ".join(f"{c['object_name']} {c['kind']}" for c in body.get("changes", []))
                log.info("Stored: %s", changes or "baseline")
            elif body.get("phase") != last_phase:
                log.info("Phase: %s %s", body.get("phase"), body.get("message", ""))
            last_phase = body.get("phase")
            watched = bool(body.get("live_viewer"))
        except (requests.RequestException, ValueError) as exc:  # ValueError: non-JSON reply
            log.warning("Backend not reachable or bad reply (%s); retrying", exc.__class__.__name__)
            time.sleep(3)
            continue

        # Someone is watching live on the Cameras page: until the next analysis
        # frame is due, send small video-only frames (~10/s, not analyzed).
        while watched and running and time.monotonic() - started < args.interval:
            tick = time.monotonic()
            cap.grab()
            ok, frame = cap.retrieve()
            if not ok or frame is None:
                break
            try:
                res = session.post(
                    live_url, data={"device_id": args.id},
                    files={"image": ("live.jpg", encode(frame, LIVE_MAX_WIDTH, 60), "image/jpeg")}, timeout=5,
                )
                res.raise_for_status()
                watched = bool(res.json().get("live_viewer"))
            except (requests.RequestException, ValueError):
                break
            time.sleep(max(0.0, LIVE_FRAME_SECONDS - (time.monotonic() - tick)))
        time.sleep(max(0.0, args.interval - (time.monotonic() - started)))

    if cap is not None:
        cap.release()
    log.info("Stopped")
    return 0


if __name__ == "__main__":
    sys.exit(main())
