"""Live 3D model of the surroundings (the Space page)."""

from __future__ import annotations

import asyncio

from fastapi import APIRouter, HTTPException, Response, status

from app.api.deps import AppContainer, Space, UserId
from app.schemas.space import CameraHeightCommand, ExperimentCommand, RigCommand, SpaceState

router = APIRouter(prefix="/space", tags=["space"])


@router.get("", response_model=SpaceState)
async def space_state(user_id: UserId, space: Space) -> SpaceState:
    """Cameras, people and objects in 3D. Poll it: the model updates only while
    this is being requested. Debug recording requires explicit local opt-in."""
    return space.state(user_id)


@router.get("/surface")
async def space_surface(user_id: UserId, space: Space) -> Response:
    """Mapped surfaces as one triangle mesh (binary, see `pack_surface`). Fetch again
    when `map_version` changes."""
    version, data = space.surface(user_id)
    return Response(
        content=data,
        media_type="application/octet-stream",
        headers={"Cache-Control": "no-store", "X-Map-Version": str(version)},
    )


@router.get("/objects/{object_id}/paint")
async def object_paint(object_id: int, user_id: UserId, space: Space) -> Response:
    """A picture of one thing in the model, straightened (JPEG). Fetch again when
    its `paint` version changes."""
    data = await asyncio.to_thread(space.paint, user_id, object_id)
    if data is None:
        raise HTTPException(404, "No picture of this yet.")
    return Response(content=data, media_type="image/jpeg", headers={"Cache-Control": "private, no-store"})


@router.delete("", status_code=status.HTTP_204_NO_CONTENT)
async def reset_space(user_id: UserId, space: Space) -> Response:
    """Throw the model away and rebuild it from what the cameras see now."""
    space.reset(user_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put("/camera-height", status_code=status.HTTP_204_NO_CONTENT)
async def camera_height(command: CameraHeightCommand, user_id: UserId, space: Space) -> Response:
    """Automatic mode: one camera's tape-measured height above the floor. The
    model then takes its true size from it instead of guessing. Send no height
    to forget it."""
    try:
        space.set_camera_height(user_id, command.device_id, command.height_m)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/rig")
async def calibration(command: RigCommand, user_id: UserId, space: Space, container: AppContainer):
    try:
        import cv2
        from app.services.space.rig import RigDraft
    except (ImportError, AttributeError) as exc:
        raise HTTPException(503, "Fixed rig requires OpenCV with ArUco support.") from exc
    env = command.environment_id
    session = space._session(user_id)
    async with session.calibration_lock:
        if command.action == "handheld":
            space.switch_mode(user_id)
            return dict(environment=env, cameras=[], rounds=0)
        repo = container.repos.calibrations
        revision, data = await asyncio.to_thread(repo.draft, user_id, env)
        action = command.action
        conflict = "Progress changed in another tab. Resume before editing."
        if action not in ("status", "resume") and command.revision is not None and command.revision != revision:
            raise HTTPException(409, conflict)
        live = space.watch.rig_images(user_id, env)
        invalid = None
        if data and action not in ("discard", "restart"):
            try:
                draft = RigDraft.restore(env, data)
            except ValueError as exc:
                invalid = str(exc)
                if action not in ("status", "resume"):
                    raise HTTPException(409, invalid) from exc
                draft = RigDraft(env)
        else:
            draft = RigDraft(env, {} if action == "restart" else await asyncio.to_thread(repo.load, user_id, env))

        async def persist(profiles=None):
            nonlocal revision, data
            data = {} if profiles or action == "discard" else draft.snapshot()
            if not await asyncio.to_thread(repo.checkpoint, user_id, env, revision, data, profiles):
                raise HTTPException(409, conflict)
            revision += 1

        try:
            if action == "single":
                from app.services.space.calibration import fit_lens
                from app.services.space.single import reconstruct

                camera = next((c for c in live if c.device_id == command.device_id), None)
                if camera is None:
                    raise ValueError("Waiting for a fresh fixed Station frame.")
                profile = draft.profiles.get(camera.device_id)
                preview = not (profile and profile.get("lens"))
                if preview:
                    samples = draft.samples.get(camera.device_id)
                    if not command.allow_preview or not samples:
                        raise ValueError("Calibrate this lens before reconstructing.")
                    cfg, views, _ = samples
                    # Request-local only. Do not alter draft.profiles or validated rigs.
                    lens = await asyncio.to_thread(fit_lens, views, cfg["size"], preview=True)
                    profile = dict(config=cfg, lens=lens)
                if not space.enabled:
                    raise HTTPException(503, "Enable SPACE_3D and VISION_MODE=yolo_world.")
                data = await reconstruct(space, camera, profile)
                return Response(data, media_type="application/octet-stream", headers={
                    "Cache-Control": "private, no-store",
                    "X-Frame-Received": camera.source.received_at.isoformat(),
                    "X-Lens-Mode": "preview" if preview else "calibrated",
                    "X-Lens-RMS": str(profile["lens"]["rms_px"]),
                })
            if action == "start":
                if not space.enabled:
                    raise ValueError("Enable SPACE_3D and VISION_MODE=yolo_world to start reconstruction.")
                space.switch_mode(user_id, env, draft.validated(live, command.height_m), command.sync_mode)
            elif action in ("lens", "reset_lens"):
                camera = next((c for c in live if c.device_id == command.device_id), None)
                if not camera:
                    raise ValueError("No recent fixed frame. Check Station, role and environment.")
                before = len(draft.samples.get(camera.device_id, (None, []))[1])
                try:
                    await asyncio.to_thread(draft.lens, camera, action == "reset_lens")
                except ValueError:
                    # A valid new view may still leave the joint fit underconstrained.
                    if len(draft.samples.get(camera.device_id, (None, []))[1]) > before:
                        await persist()
                    raise
                await persist()
            elif action == "pose":
                profiles = await asyncio.to_thread(draft.shared, live, command.height_m)
                await persist(profiles)
                if profiles:
                    draft.profiles = profiles
                    draft.pending = False
            elif action in ("discard", "restart", "save"):
                await persist()
            return dict(**draft.status(live), revision=revision, draft_id=data.get("session"),
                        updated=data.get("updated"), draft_error=invalid, height=draft.height)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        except cv2.error as exc:
            raise HTTPException(422, "Unusable calibration image. Check focus and board visibility.") from exc


@router.post("/benchmark")
async def benchmark(command: ExperimentCommand, user_id: UserId, space: Space):
    from app.services.space.benchmark import Experiment, measure, stamp
    s = space._session(user_id)
    if not s.environment:
        raise HTTPException(409, "Start a calibrated fixed rig first.")
    action = command.action
    try:
        distances = measure(s.map.profiles, command.truth)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    if action == "measure":
        return distances
    if action == "reset":
        s.experiment = None
        return {}
    if action == "start":
        if s.experiment:
            raise HTTPException(409, "Export or reset the current experiment first.")
        if command.point and not command.item:
            raise HTTPException(422, "Set an item name for position measurements.")
        s.experiment = Experiment(s, space.settings, command.truth, command.item, command.point)
    if not s.experiment:
        raise HTTPException(409, "Start an experiment first.")
    if action == "stop" and not s.experiment.end:
        s.experiment.end = stamp()
    if action in ("json", "csv"):
        if not s.experiment.end:
            raise HTTPException(409, "Stop the experiment before exporting.")
        return {"content": await asyncio.to_thread(s.experiment.export, action)}
    return s.experiment.summary()
