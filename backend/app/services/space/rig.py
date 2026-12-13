"""Numeric observations only. A validated rig stays usable after a discarded draft."""
from datetime import UTC, datetime, timedelta
from dataclasses import dataclass, field
from uuid import uuid4

import cv2
import numpy as np

from app.services.space.calibration import (
    BOARD, MIN_VIEWS, POSE_VIEWS, PRINTED_SIDE, board_of, estimate_lens, fit_lens, grid_points, lens_points, resize_k,
    same_board,
    signature, solve_pose, stable_pose,
)

ROLES = {"camera_a", "camera_b", "camera_c"}


def config(c):
    src = c.source
    if not src or not src.rig_config or not src.camera_role:
        raise ValueError("Enable Fixed rig on Station and assign a role.")
    return dict(optics=src.rig_config, angle=src.screen_angle_deg, role=src.camera_role,
                size=[c.image.width, c.image.height])


def checked_lens(c, profile):
    if profile.get("config") != config(c):
        raise ValueError("Lens, zoom, crop, orientation, role or resolution changed. Recalibrate.")
    lens = profile["lens"]
    k = resize_k(lens["k"], lens["resolution"], (c.image.width, c.image.height))
    return k, np.asarray(lens["distortion"])


def validate_group(live, environment):
    if (len(live) != 3 or {c.source.camera_role for c in live} != ROLES or
            len({c.device_id for c in live}) != 3 or
            any(c.source.environment_id != environment for c in live)):
        raise ValueError("Connect three fresh fixed Stations in this environment with distinct roles A, B, C.")


def gray(c):
    if c.image.width * c.image.height > 12_000_000:
        raise ValueError("Select a camera resolution below 12 MP.")
    return cv2.imdecode(np.frombuffer(c.image.data, np.uint8), cv2.IMREAD_GRAYSCALE)


@dataclass
class RigDraft:
    environment: str
    profiles: dict = field(default_factory=dict)
    samples: dict = field(default_factory=dict)
    poses: list = field(default_factory=list)
    height: float | None = None
    side: float = PRINTED_SIDE  # m: the A3 print, or smaller on a tablet screen
    pending: bool = False
    session_id: str = field(default_factory=lambda: uuid4().hex)
    created: str = field(default_factory=lambda: datetime.now(UTC).isoformat())

    def snapshot(self):
        samples = {d: [cfg, [[xyz.tolist(), uv.tolist()] for xyz, uv in points]]
                   for d, (cfg, points, _) in self.samples.items()}
        poses = [{d: [at.isoformat(), mat.tolist(), float(err)]
                  for d, (at, (mat, err)) in obs.items()} for obs in self.poses]
        return dict(schema=1, board=BOARD, lens_board="8x5-46-34-4x4_50", session=self.session_id,
                    created=self.created, updated=datetime.now(UTC).isoformat(), profiles=self.profiles,
                    samples=samples, poses=poses, height=self.height, side=self.side, pending=self.pending,
                    stage="board" if len(self.profiles) >= 3 else "lens")

    @classmethod
    def restore(cls, env, data):
        if (data.get("schema") != 1 or data.get("board") != BOARD or
                data.get("lens_board") != "8x5-46-34-4x4_50" or
                datetime.now(UTC)-datetime.fromisoformat(data["updated"]) > timedelta(days=7)):
            raise ValueError("Draft expired or incompatible. Discard it or restart calibration.")
        draft = cls(env, data["profiles"], height=data["height"], side=data.get("side", PRINTED_SIDE), pending=data["pending"],
                    session_id=data["session"], created=data["created"])
        for d, (cfg, points) in data["samples"].items():
            views = [(np.float32(xyz), np.float32(uv)) for xyz, uv in points]
            draft.samples[d] = cfg, views, [signature(*v, cfg["size"]) for v in views]
        draft.poses = [{d: (datetime.fromisoformat(at), (np.array(mat), err))
                        for d, (at, mat, err) in obs.items()} for obs in data["poses"]]
        return draft

    def lens(self, c, reset=False):
        d = c.device_id
        if reset:
            self.samples.pop(d, None)
            self.profiles.pop(d, None)
            self.poses.clear()
            return
        cfg = config(c)
        if max(cfg["size"]) < 960:
            raise ValueError("Use at least 960 pixels on the long side for calibration.")
        settings, samples, signatures = self.samples.setdefault(d, (cfg, [], []))
        if settings != cfg:
            raise ValueError("Camera configuration changed. Reset this lens.")
        points = lens_points(gray(c))
        sig = signature(*points, cfg["size"])
        if any(np.linalg.norm(sig - old, axis=1).mean() < .045 for old in signatures):
            raise ValueError("Similar view. Move the board toward another corner or tilt it.")
        if len(samples) >= 24:
            raise ValueError("Reset this lens and collect sharper, varied views.")
        samples.append(points)
        signatures.append(sig)
        self.poses.clear()
        self.profiles.pop(d, None)
        if len(samples) >= MIN_VIEWS:
            self.profiles[d] = dict(config=cfg, lens=fit_lens(samples, cfg["size"]))

    def estimate(self, c):
        """Skip the ChArUco views: estimate this camera's lens from the shared
        GridBoard it sees now. Replaces any lens views collected so far."""
        d = c.device_id
        cfg = config(c)
        if max(cfg["size"]) < 960:
            raise ValueError("Use at least 960 pixels on the long side for calibration.")
        lens = estimate_lens(*grid_points(gray(c), self.side), cfg["size"])
        self.samples.pop(d, None)
        self.poses.clear()
        self.profiles[d] = dict(config=cfg, lens=lens)
        return lens["estimated"]

    def use_board(self, side):
        """A different board (another screen, or the print) starts the board rounds over."""
        if side and abs(side - self.side) > 1e-6:
            self.side = float(side)
            self.poses.clear()

    def shared(self, live, height):
        validate_group(live, self.environment)
        self.pending = True
        if self.height != height or len(self.poses) == POSE_VIEWS:
            self.height = height
            self.poses.clear()
        current = {}
        for c in live:
            d = c.device_id
            if d not in self.profiles:
                raise ValueError(f"Calibrate the lens on {d} first.")
            if self.poses and (d not in self.poses[-1] or self.poses[-1][d][0] >= c.source.received_at):
                raise ValueError("Wait for a fresh frame from every phone.")
            try:
                k, dist = checked_lens(c, self.profiles[d])
                pose = solve_pose(*grid_points(gray(c), self.side), k, dist, height)
            except ValueError as e:
                raise ValueError(f"{c.source.camera_role}: {e}") from e
            current[d] = (c.source.received_at, pose)
        self.poses.append(current)
        if len(self.poses) < POSE_VIEWS:
            return None
        version = uuid4().hex
        return {d: dict(config=self.profiles[d]["config"], lens=self.profiles[d]["lens"], version=version,
                        pose=stable_pose([p[d][1] for p in self.poses], height, self.side)) for d in current}

    def validated(self, live, height=None):
        if self.pending:
            raise ValueError("Finish all three shared board rounds before starting.")
        validate_group(live, self.environment)
        active = {}
        for c in live:
            p = self.profiles.get(c.device_id, {})
            board = p.get("pose", {}).get("board")
            if not p.get("version") or not same_board(board, board_of((board or {}).get("side", 0) or PRINTED_SIDE)):
                raise ValueError("Validate all three cameras against the same shared GridBoard.")
            checked_lens(c, p)
            if height is not None and p["pose"]["height"] != height:
                raise ValueError("Board height changed. Repeat all three shared board rounds.")
            active[c.device_id] = p
        if len({p["version"] for p in active.values()}) != 1:
            raise ValueError("Different calibration versions. Repeat the shared board step.")
        return active

    def status(self, live):
        cameras = []
        for c in live:
            d = c.device_id
            p = self.profiles.get(d, {})
            expected = self.samples[d][0] if d in self.samples else p.get("config")
            match = expected == config(c)
            pose = p.get("pose") if match and not self.pending else None
            cameras.append(dict(device=d, role=c.source.camera_role, size=config(c)["size"],
                                samples=len(self.samples[d][1]) if d in self.samples else 0,
                                version=p.get("version"), mismatch=bool(expected and not match), lens=p.get("lens") if match else None, pose=pose))
        return dict(environment=self.environment, rounds=len(self.poses), cameras=cameras)
