"""One item's path through the day, from real Watch-mode memories."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

from app.schemas.observations import ObservationOut
from app.services.journey_service import build_stops
from tests.conftest import image_bytes
from tests.test_watch import det, send, watch_env  # noqa: F401

START = datetime(2026, 12, 12, 9, 0, tzinfo=UTC)


def at(minutes: int) -> datetime:
    return START + timedelta(minutes=minutes)


class Day:
    """Builds the frames and observations the watcher would have stored."""

    def __init__(self) -> None:
        self.frames: list[dict] = []
        self.observations: list[ObservationOut] = []

    def seen(self, minutes: int, *places: str, cam: str = "a", conf: float = 0.8) -> None:
        frame_id = str(uuid.uuid4())
        self._frame(frame_id, minutes, cam, [], ["wallet"])
        for i, place in enumerate(places):
            self.observations.append(
                ObservationOut(
                    id=uuid.uuid4(), object_id=uuid.UUID(int=1), object_name="Wallet", frame_id=frame_id,
                    location_description=place, confidence=conf - i * 0.1, source="vision",
                    observed_at=at(minutes), created_at=at(minutes),
                )
            )

    def gone(self, minutes: int, name: str = "wallet", cam: str = "a", visible: tuple[str, ...] = ()) -> None:
        lost = [{"kind": "disappeared", "object_name": name}]
        self._frame(str(uuid.uuid4()), minutes, cam, lost, list(visible))

    def _frame(self, frame_id: str, minutes: int, cam: str, lost: list, visible: list) -> None:
        meta = {"device_id": cam, "camera_name": cam.upper(), "disappeared": lost, "visible": visible}
        self.frames.append({"id": frame_id, "captured_at": at(minutes).isoformat(), "metadata": meta})

    def stops(self):
        return build_stops("Wallet", self.observations, self.frames[::-1])  # order must not matter


def test_repeat_sightings_in_one_place_are_one_stop() -> None:
    day = Day()
    day.seen(0, "Desk")
    day.seen(30, "Desk")
    day.seen(60, "Shelf")
    desk, shelf = day.stops()
    assert (desk.location, desk.sightings, desk.first_seen, desk.last_seen) == ("Desk", 2, at(0), at(30))
    assert desk.observation.observed_at == at(30)
    assert desk.left_at is None  # moved on, but no disappearance was recorded
    assert (shelf.location, shelf.camera_name) == ("Shelf", "A")


def test_disappearing_ends_a_stop_and_coming_back_starts_a_new_one() -> None:
    day = Day()
    day.seen(0, "Desk")
    day.gone(20)
    day.seen(50, "Desk")
    first, second = day.stops()
    assert first.left_at == at(20)
    assert second.first_seen == at(50) and second.left_at is None


def test_disappearing_only_ends_the_stop_on_that_camera() -> None:
    day = Day()
    day.seen(0, "Desk", cam="a")
    day.seen(5, "Hall", cam="b")
    day.gone(10, cam="a")
    day.gone(12, name="keys", cam="b")
    desk, hall = day.stops()
    assert desk.left_at == at(10) and hall.left_at is None


def test_look_alikes_do_not_invent_moves() -> None:
    day = Day()
    day.seen(0, "Desk")
    day.seen(10, "Shelf", "Desk")  # two wallets; the shelf one scores higher
    day.gone(20, visible=("wallet",))  # one left, the other is still there
    (only,) = day.stops()
    assert only.location == "Desk" and only.look_alikes == 1 and only.left_at is None


def test_a_long_stay_lasts_until_the_last_frame_that_still_had_it() -> None:
    day = Day()
    day.seen(0, "Desk")
    day.gone(90, name="mug", visible=("wallet",))  # another item left; the wallet was still there
    (desk,) = day.stops()
    assert desk.last_seen == at(90) and desk.sightings == 1 and desk.left_at is None


def test_journey_endpoint_from_watch_mode(watch_env) -> None:  # noqa: F811
    client, vision = watch_env
    vision.detections = [det("wallet", 0.1, 0.6)]
    send(client, image_bytes(box=(20, 140)))
    vision.detections = [det("wallet", 0.7, 0.2)]
    send(client, image_bytes(box=(230, 30)))
    send(client, image_bytes(box=(230, 30)))

    vision.detections = []  # taken: one miss, then confirmed
    for _ in range(3):
        send(client, image_bytes(box=(20, 140)))

    wallet = client.get("/api/objects").json()["items"][0]
    journey = client.get(f"/api/objects/{wallet['id']}/journey").json()
    assert journey["object"]["name"] == "wallet"
    assert [s["location"] for s in journey["stops"]] == [
        "Desk · lower left of the frame", "Desk · upper right of the frame",
    ]
    first, last = journey["stops"]
    assert first["last_seen"] == last["first_seen"]  # tracked on the spot until it moved
    assert first["left_at"] is None and last["left_at"] > last["first_seen"]
    assert all(client.get(s["observation"]["image_url"]).status_code == 200 for s in journey["stops"])


def test_journey_of_unknown_object_is_404(watch_env) -> None:  # noqa: F811
    client, _ = watch_env
    assert client.get(f"/api/objects/{uuid.uuid4()}/journey").status_code == 404
