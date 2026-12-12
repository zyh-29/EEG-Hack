# Stage 1 · Three fixed phone cameras

## Baseline and changes

The initial local checkout was clean on `main` at `3d15bef`, with only an earlier Watch API. The locally available `de5cc9e` vision snapshot contained the complete station, registry, privacy, items, alerts and MJPEG paths. The implementation base is `0fcc0f7`, the mainline merge of that snapshot. Only the Claude Stop hook differed between these two source trees. A newer vision-only commit (`38e9035`) has separate 3D experiments. This change targets the mainline camera paths. The Stop hook stages files and can commit and push; it was never run.

| Files | Responsibility |
| --- | --- |
| `backend/app/api/watch.py`, `schemas/watch.py`, `core/errors.py` (under `backend/app/` for schemas and errors) | Multipart validation, UTC source contract, role/session conflicts, source-pinned previews |
| `backend/app/services/watch_service.py` | Admission, per-device snapshots, per-box provenance, storage metadata, readiness signals and detector backoff |
| `frontend/src/lib/camera-identity.ts`, `src/app/station/page.tsx`, `src/app/camera/page.tsx` (frontend) | Persistent spatial settings, rear-camera station setup and local video lifecycle |
| `frontend/src/hooks/use-camera.ts`, `use-watch.ts`, `use-wake-lock.ts` | Canvas acquisition, session sequencing, cancellation, bounded retries and wake-lock cleanup |
| `frontend/src/services/api.ts`, `src/types/index.ts`, `src/app/cameras/page.tsx`, `src/components/camera/live-overlay.tsx` (frontend) | Typed transport, analysis freshness, boxes on the matching preview, selectable live view |
| `frontend/scripts/dev-phone.mjs`, `README.md`, this guide, `backend/tests/test_watch.py` | Trusted certificate option, deployment, acceptance and regressions |

Each phone sends one non-overlapping analysis upload approximately every second (JPEG, maximum width 960). Next forwards same-origin REST to FastAPI. WatchService validates the upright pixels, admits the frame to the existing registry, performs motion/settling/heartbeat checks under the device lock, and shares one locked YOLO-World model. A busy device accepts the latest metadata and drops extra analysis work. Change-triggered storage still uses the existing memory and observation repositories. A selected MJPEG viewer requests an additional stream of small JPEGs (up to 10/s, width 640). That path has its own latest-image slot/sequence for serving video and never advances analysis provenance. Both paths can publish to the live slot.

## Identity and frame contract

Each browser keeps its original `device_id` in the same localStorage entry. Use one station tab per phone, the same HTTPS origin and a persistent browser profile. Names and locations are labels. The shared `environment_id` and optional role (`camera_a`, `camera_b`, `camera_c`) identify the mounting assignment. The server reserves each role per user/environment before asynchronous analysis begins. An offline record retains its reservation for reconnect. To transfer it, stop the old phone and remove its offline card, or start it with its role unassigned. Backend restart or registry eviction clears reservations; stations reannounce their saved settings. Historical device IDs stay in their memories.

**Submit** multipart `POST /api/watch/frame` with `image`, the existing device/name/location fields, and any applicable fields below.

| Field | Definition |
| --- | --- |
| `capture_session_id`, `frame_sequence` | New random run ID on Start/recovery. Browser sequences start at 1 and increase per analysis capture. Gaps are valid. Providing a sequence requires a session. |
| `captured_at` | Phone UTC ISO timestamp immediately before canvas draw. This approximates acquisition at the browser, with unknown sensor delay and phone clock offset. An explicit timezone is required. |
| `received_at` | Server UTC at handler entry after multipart parsing and before image validation. Server-owned. `last_analysis` is the separate server analysis-completion time. |
| `frame_width`, `frame_height` | Actual uploaded, EXIF-corrected dimensions. Optional declarations must match. Each phone can have a different raster. |
| `environment_id`, `camera_role`, `calibration_ref` | Optional assignment and an opaque future calibration lookup key. A role requires an environment. Calibration status is always `uncalibrated`. Intrinsics, extrinsics, focal length and physical pose are unknown. |
| `screen_angle_deg` | Optional browser screen orientation at capture. The angle describes the display and cannot establish a physical camera rotation. |

Within a session, duplicate/decreasing sequences return HTTP 409 before counters or scenes change. A new session can restart the sequence; the registry remembers the last 32 retired session IDs per camera. These guards last for the lifetime of the in-memory device record. Role conflicts also return 409. Invalid declared dimensions, role combinations and timestamps return 422. Legacy uploads keep unknown client fields null and retain server receipt and decoded dimensions. The system cannot order unsequenced legacy frames by acquisition time.

## Stage 2 read interface

Read the Pydantic `FrameSource` and `SpatialObservation` in `backend/app/schemas/watch.py` and their TypeScript equivalents in `frontend/src/types/index.ts`. The frame response, `GET /api/watch/status?device_id=…` and each entry in `GET /api/watch/cameras` expose:

- `latest_received` — most recent accepted **analysis-path** upload, including busy and motion-only frames.
- `latest_analyzed` — source of the last published successful analysis and its preview. `spatial_observations[]` contains `{ source, label, confidence, bounding_box }` measured on that frame. A successful empty detection publishes an empty array.
- `latest_stored` — source of the last successfully stored change frame for this registered device. It can be much older. Reset clears the analyzed snapshot and preview and preserves stored provenance.
- `scene[]` — tracker state used by Recall. Each box has its own source. A hidden item can retain a box from an earlier analysis. For calibration/fusion use `spatial_observations`; deduplicate repeated polls by `(device_id, capture_session_id, frame_sequence)` when available.

For example, after analysis of sequence 105, an idle upload of 106 returns `analyzed=false`, `latest_received.frame_sequence=106` and `latest_analyzed.frame_sequence=105`. The spatial observations still reference 105. Bind previews by requesting `GET /api/watch/cameras/{device_id}/preview?source_received_at=<URL-encoded latest_analyzed.received_at>`. A 409 means to refresh the snapshot. The preview is resized and privacy-processed. Stored observations point by `frame_id` to `GET /api/memories/{id}`, whose `metadata.frame_source` describes the actual stored image. Older memories may lack this key. For legacy Watch uploads the required memory-level `captured_at` uses receipt time, while the authoritative client `metadata.frame_source.captured_at` stays null.

Boxes use normalized top-left `x,y,width,height` on the upright analyzed raster. Multiply by that source's own width and height for pixels. The browser scales proportionally when encoding; front-camera CSS mirroring, card layout and preview resizing do not transform the source coordinates. For a cropped display, account for its scale and crop offsets. A bottom-center feature can be derived as `(x + width/2, y + height)` in this 2D image. Keep separate calibrations for different mounts, lenses, zooms, crop modes and orientations. Compare phone timestamps only with independently measured clock offsets. Server receipt includes network delay.

## Trusted HTTPS and network

1. Use the README setup and a single FastAPI worker on `127.0.0.1:8000`. Keep `NEXT_PUBLIC_API_URL` unset. Select a private LAN or trusted password-protected hotspot with client-to-client access. Allow the frontend port 3000 only on that network. Development uses a shared fixed user; avoid public tunnels, port forwarding and untrusted peers.
2. Run `cd frontend && npm run dev:phone`. The station URL must use the exact LAN IP in the certificate's SAN. The generated self-signed leaf may show the page while camera access still fails.
3. For the trusted-CA path, use a local CA you control. For example, with mkcert installed, from `frontend/` run the following, replacing the example IP. Keep the private keys on the computer.

   ```sh
   mkdir -p certificates
   mkcert -cert-file certificates/lan.pem -key-file certificates/lan-key.pem 192.168.1.20 localhost 127.0.0.1
   mkcert -CAROOT
   npm run dev:phone -- --cert certificates/lan.pem --key certificates/lan-key.pem
   ```

   Transfer only the public `rootCA.pem` from the reported CA directory to consenting demo devices, using a trusted channel. On iOS install the profile, then enable full trust under **Settings → General → About → Certificate Trust Settings**. On Android install it as a CA certificate in the security/credential settings; paths and managed-device policies vary. Reopen the station and verify browser trust. Remove the demo CA after use. [mkcert mobile instructions](https://github.com/FiloSottile/mkcert#mobile-devices)
4. If a phone cannot load the page, check the current IP, LAN firewall and Wi-Fi client isolation. Switch all four devices to the trusted hotspot if the venue blocks peer traffic. If the IP changes, reissue the certificate; changing origin also changes the browser's storage namespace. If the page loads, confirm `window.isSecureContext === true` and `typeof navigator.mediaDevices?.getUserMedia === "function"`, then grant site and OS camera permission. If capture works but uploads fail, open `/api/health` **on the station origin**, then check FastAPI locally. [Browser camera permission and secure contexts](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia)

## Verification

Backend baseline **64 passed**. Stage 1 **68 passed**, with the same upstream Starlette TestClient deprecation warning. TypeScript, ESLint and production builds passed for the baseline and modified frontend. Initial restricted builds hit Google Fonts access and Turbopack worker socket errors; fresh build caches with the required access resolved both.

The suite exercises search/history, changed-only storage, preview privacy, stream frames, alerts, item matching, three concurrent identities, busy/failure recovery, role conflicts, stale sessions, clock/dimension checks, and occluded versus measured boxes. A separate Chromium browser run used three isolated profiles with synthetic video, the real Next.js proxy and a mock FastAPI backend. It verified previews, on-demand MJPEG selection, Dim, Stop, offline detection, refresh, same-ID reconnect and duplicate-role rejection.

**Ten-minute software simulation.** A single FastAPI process with in-process ASGI HTTP clients, SQLite, synthetic JPEGs, privacy enabled and a scripted detector received 600 frames per station (1.00/s each). The test used a 10-second heartbeat to exercise repeated analysis. Production defaults remain unchanged.

| Station and input | Completed analyses | Response p50 / p95 |
| --- | ---: | ---: |
| A · 640×480 | 55 | 12.2 / 26.5 ms |
| B · 480×640 | 55 | 13.2 / 29.1 ms |
| C · 960×540 | 55 | 15.3 / 34.4 ms |

One 30-second A viewer consumed 300 extra frames through the stream generator. Across all stations the analysis-path response p95 was 49.4 ms during that window and 30.2 ms elsewhere. No busy drops occurred at the paced workload. The blocked-detector regression separately forced a busy drop on A while B and C finished. Process CPU time was 14.7 s over 600 s; sampled process peak RSS rose from 87.5 to 108.3 MiB, including test clients. This high-water measurement cannot establish long-term heap behavior. LAN latency, real model contention, GPU load, detection accuracy and phone battery/thermal behavior require hardware measurements.

## Physical acceptance · pending

- [ ] Mount **three separate smartphones** at overlapping angles on a controlled scene. Use consenting participants. Power the phones, unlock screens and open the trusted `/station` origin on each.
- [ ] Assign one shared environment and three distinct roles. Record the displayed device IDs, orientation and mount for A/B/C. Choose **Back camera**, grant access and start all three.
- [ ] Open `/cameras`. Confirm all three online, distinct analyzed previews and independent scenes. Check received timestamps advance. A quiet scene may wait for the five-minute default heartbeat.
- [ ] Move an object through the overlap, then let it settle. Inspect each camera's observations, source sequence, dimensions and preview. Confirm Search and Memories can find a stored change.
- [ ] Open just A live, verify only A shows **Viewed live**, then close it. Test Dim and return. Verify privacy blurring in the configured demo scene.
- [ ] Disconnect C for longer than 15 seconds. A/B should keep advancing. Reconnect C at the same origin, resume if prompted, and verify its old ID/role and advancing counts. Stop/restart starts a fresh capture session. Test background/foreground and interrupted tracks on each actual OS.
- [ ] Run for at least 10 minutes. Record per-phone count deltas divided by elapsed seconds, analyzed source changes, preview age, upload latency, contention/errors and host CPU/GPU/RSS with and without one viewer. Record OS/browser and actual rear-camera choice. Leave this checklist pending until observed on hardware.
