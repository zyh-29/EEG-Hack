"""Alerts: tell the user when an item they care about moves or disappears.

Rules are item names. Events come from the change log Watch mode already
records on each stored frame, so nothing extra is computed or stored.
"""

from __future__ import annotations

import asyncio
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Path, Query, Response, status
from pydantic import BaseModel

from app.api.deps import AppContainer, Billing, UserId

router = APIRouter(prefix="/alerts", tags=["alerts"])

ALERT_KINDS = {"disappeared", "moved"}
SCAN_FRAMES = 100

Name = Annotated[str, Path(min_length=1, max_length=120)]


class AlertEvent(BaseModel):
    id: str
    object_name: str
    kind: Literal["disappeared", "moved"]
    location: str | None = None
    previous_location: str | None = None
    camera_name: str | None = None
    location_name: str | None = None
    frame_id: str
    at: datetime


class AlertFeed(BaseModel):
    rules: list[str]
    events: list[AlertEvent]
    cursor: datetime | None = None  # pass back as `since` to get only newer events


def _norm(name: str) -> str:
    return " ".join(name.split()).lower()


@router.get("/rules", response_model=list[str])
async def list_rules(user_id: UserId, container: AppContainer) -> list[str]:
    return await asyncio.to_thread(container.repos.alerts.names, user_id)


@router.put("/rules/{name}", status_code=status.HTTP_204_NO_CONTENT)
async def add_rule(name: Name, user_id: UserId, container: AppContainer, billing: Billing) -> Response:
    await asyncio.to_thread(billing.require, user_id, "alerts")
    await asyncio.to_thread(container.repos.alerts.add, user_id, _norm(name))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/rules/{name}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_rule(name: Name, user_id: UserId, container: AppContainer) -> Response:
    await asyncio.to_thread(container.repos.alerts.remove, user_id, _norm(name))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/events", response_model=AlertFeed)
async def events(
    user_id: UserId,
    billing: Billing,
    container: AppContainer,
    since: Annotated[datetime | None, Query(description="Only events after this time")] = None,
) -> AlertFeed:
    """Moves/disappearances of alerted items. Without `since`, returns no events
    and a cursor (so a freshly opened app doesn't replay old alerts)."""
    if not await asyncio.to_thread(billing.has, user_id, "alerts"):
        # Free plan: keep the app's poller quiet instead of erroring every few seconds.
        return AlertFeed(rules=[], events=[], cursor=since)
    return await asyncio.to_thread(_feed, container, user_id, since)


def _feed(container, user_id: str, since: datetime | None) -> AlertFeed:
    from datetime import UTC

    rules = container.repos.alerts.names(user_id)
    frames = container.repos.frames.list(user_id, SCAN_FRAMES, 0)  # newest first
    if not frames:
        return AlertFeed(rules=rules, events=[], cursor=since)

    def when(f) -> datetime:
        v = f["captured_at"]
        d = datetime.fromisoformat(v) if isinstance(v, str) else v
        return d if d.tzinfo else d.replace(tzinfo=UTC)

    newest = when(frames[0])
    if since is None:
        return AlertFeed(rules=rules, events=[], cursor=newest)
    if since.tzinfo is None:
        since = since.replace(tzinfo=UTC)

    wanted = set(rules)
    out: list[AlertEvent] = []
    for f in frames:
        at = when(f)
        if at <= since:
            break
        meta = f.get("metadata") or {}
        # Watch frames keep appeared/moved in "changes" and disappearances apart.
        for i, c in enumerate([*(meta.get("changes") or []), *(meta.get("disappeared") or [])]):
            if c.get("kind") in ALERT_KINDS and _norm(c.get("object_name", "")) in wanted:
                out.append(
                    AlertEvent(
                        id=f"{f['id']}:{i}",
                        object_name=c["object_name"],
                        kind=c["kind"],
                        location=c.get("location"),
                        previous_location=c.get("previous_location"),
                        camera_name=meta.get("camera_name"),
                        location_name=f.get("location_name"),
                        frame_id=f["id"],
                        at=at,
                    )
                )
    out.reverse()  # oldest first
    return AlertFeed(rules=rules, events=out, cursor=max(newest, since))
