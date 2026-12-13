# Three fixed phones in one room

This is an experimental mode. The phone poses and floor come from a measured board. Depth is still inferred. **By default keep the shared GridBoard visible and stationary throughout reconstruction.** See the [Phase 3 results and limitations](PHASE3.md) before trying board removal. A good board fit does not certify room geometry.

## Print and measure

Print both single-page vector PDFs on A3 landscape (420 × 297 mm), **100% actual size**. Disable Fit, Shrink and borderless enlargement. Check the bottom line between tick centres with a ruler. It must be 100 mm. Also measure a square in both axes. Reprint if dimensions differ. Mount flat on rigid, matte backing.

| Sheet | Pattern | Dictionary | Use |
| --- | --- | --- | --- |
| [01 ChArUco](charuco-a3.pdf) | 8 × 5 squares at 46 mm, 34 mm markers centred with 6 mm margins, 368 × 230 mm overall | DICT_4X4_50, IDs 0–19 | Move this board for each lens |
| [02 GridBoard](grid-a3.pdf) | 3 × 2 markers at 120 mm, 14 mm gaps, 388 × 254 mm overall | DICT_5X5_100, IDs 0–5 | Leave one copy in the scene |

To regenerate, install ReportLab in a development venv with OpenCV 5.1 and run `python -m scripts.print_boards` from backend. Patterns use OpenCV dictionary bits. ReportLab is unnecessary at runtime.

## Run locally

Follow the [project setup](../../README.md#quick-start-macos) with Python 3.12 and Node 22. Use a fresh clone or preserve existing env files. Install the vision requirements for reconstruction. Verify the active Python has OpenCV ArUco, PyTorch and YOLO. The test environment can instead use requirements-dev and opencv-python-headless==5.1.0.95. Avoid installing multiple OpenCV distributions together.

In backend/.env use APP_ENV=development, STORAGE_MODE=local, VISION_MODE=yolo_world and SPACE_3D=true for a private local demo. Keep developer auth on a trusted private network only. Use an account already entitled to three Stations. Existing Watch limits still apply. Allow first-run weight downloads. From the repository root in two terminals run

```sh
cd backend && .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000
```

```sh
cd frontend && npm run dev:phone
```

Use the [trusted HTTPS procedure](../stage1-multi-camera.md#trusted-https-and-network) for the exact LAN IP. All clients must reach the same backend and user. Use one backend worker because live images, experiments and the active mode are held in memory. SQLite creates the table on startup. Supabase installations require migration 20261212000008_camera_calibrations.sql and 20261212000011_camera_drafts.sql in a test project before using the rig. No production migration is part of this procedure.

## Calibrate

1. Open `https://<LAN-IP>:3000/station` on each phone. Use the same Environment ID, roles camera_a, camera_b and camera_c, **Fixed rig · full-resolution frames**, and Start watching. Leave the browser visible. The app requests 1920 × 1080 and uses the actual full video frame at the Watch cadence. It sends larger images through normal Watch processing and storage. The separate 640-wide preview cannot replace calibration frames. Standard analysis normally caps width at 960.
2. On the controller open `/space`, expand **Fixed rig setup**, enter that ID, and press **Check cameras**. Refresh this check after reconnecting. Only Station frames received within five seconds qualify. Keep zoom, focus, lens and orientation stable. Capture settings are fingerprinted, including browser-reported optics, orientation and optional calibration reference. If the OS switches lenses or changes field of view invisibly, manually reset the lens draft. A device without a stable browser lens ID may need recalibration after restart.
3. Hold sheet 01 in front of one phone. Wait two seconds for each still view, then press Capture for that phone. Collect at least 12 distinct views covering the corners, edges and centre. Tilt ±20–35° about both axes and vary distance. Keep at least 14 inner corners sharp. Fit needs 65% coverage in both dimensions, overall RMS ≤1 px, each view ≤2 px and constrained focal uncertainty. Add views up to 24 or reset a poor draft. Repeat separately for B and C. Accepted observations autosave as numerical drafts. Use /space/calibrate to save, resume, reset one camera, restart or discard. On a revision conflict check cameras again before making another edit.
4. Fix the phones above the board with overlapping views. Lay sheet 02 horizontally on the floor or table. For Table enter the measured perpendicular distance from floor to printed face in **metres**, including backing. For Floor keep the print flush with the floor. Avoid a distant tiny board, backlighting and duplicate copies.
5. Press **Capture all** three times, at least two seconds apart. Each camera needs four unique markers. IPPE candidates undergo LM refinement, positive-depth and above-board checks, ≤1.5 px reprojection RMS and an ambiguity check. Three independent observations must agree within 8 cm and 2°. Read each XYZ and reprojection error. A stable solution can still be biased by a wrong print scale.
6. Press **Start fixed reconstruction**. Recheck via Diagnostics. A new solve needs fresh frames from all three cameras. Obstruction, incompatible capture settings or inconsistent depth pause live updates. A calibrated camera keeps its pose through small bumps (up to 20 cm or 6°, shown as "slightly moved, calibration kept"); only a bigger shift that lasts three rounds pauses updates and asks for the board stage again. The last published surface can remain visible. Repeat the board stage after moving a mount, and reset the lens after changing optics. Repeat Start after saving a new rig. Automatic / Handheld returns to the original SLAM path. Mode changes reset the live model for this user. After a backend restart check the saved rig and start it again.

## Repeatable validation

- Fix three phones on rigid mounts with a common view of most of the tabletop. Aim for at least half of each image overlapping, distinct viewpoints, diffuse steady lighting and a textured background. Disable sleep and keep each phone powered. Phones only need the Station browser. Run both servers on the same host.
- Measure AB, AC and BC in straight lines from active lens centre to lens centre, twice. Record the spread and the floor-to-table and floor-to-print heights separately. Mark a single object's base centre with tape. Measure X right and Z down the printed sheet from marker 0, Y up from the floor. Record dimensions in metres, time, device settings, board version and lighting. Keep the tape clear of the views.
- After calibration choose strict sync and open /space → Advanced → Fixed camera benchmark. Enter tape lengths and compare the matrix. Signed error is estimate minus tape. Percent uses absolute error divided by tape. Enter an exact unique item label and optional XYZ. Start experiment, keep Space visible, stop, export both formats, then reset. Export before changing modes, leaving the session or restarting the server. The active experiment is in memory, limited to 2,400 samples. Repeated identical failures coalesce. The duplicate fraction counts multiple visible tracks among item-visible samples and is meaningful only with one real item of that label. Step length measures stationary jitter only with the object fixed. Keep missing rounds separate.
- A. Start only A, hold still for 60 s, check Station receipt, draft and lens diagnostics. Expect missing B/C. Fixed fusion requires three phones. Use a separate handheld run for a single-view reference.
- B. Run all three stationary for 60 s. Compare tape errors, support heights, coverage and item position against independent marks. Repeat with two laptops, score counts manually. Never use the single-item duplicate field for this case.
- C. Shift one object between two marks visible in at least two views. Pause 10 s per mark. Log transition lag, jumps, identity and old copies.
- D. Suspend B for 15 s then reconnect the same device and role. Verify a missing-camera warning, aging last surface and new sequences on recovery. If optics changed, reset B and redo placement.
- E. During lens capture save, refresh, navigate away and reopen the tab. Compare observation count. Try a second stale tab. Recheck cameras after reconnecting before retry.
- F. Restart the backend with the same storage and user. Check the draft and saved rig independently. Restart fixed mode manually.
- G. Run 60 s uninterrupted in strict mode. Record usable groups/s, missing frames, buffer, clock uncertainty, upper skew and processing times. Repeat with synchronized and best effort. Strict requires a conservative skew bound ≤100 ms by default. Receipt-only alignment is uncertain. Check network load and foreground tabs if strict stalls. Check board visibility, light and mounts before recalibrating. Export failures too.

## Optional experiments

Set RIG_MULTIVIEW=true on the backend for local point refinement with a reliable group. SIFT works on undistorted model pixels. The score combines camera count, angle, depth discrepancy, pose and reprojection error, clock bound and proximity to the previous track. It is a heuristic. A mask, when present, limits feature selection. The existing DINO gallery supplies a name and reference similarity when available. No embeddings are exported.

Set RIG_MARKER_FREE=true for a separate trial. Supabase test installations also need migration 20261212000012_camera_landmarks.sql. Keep the board in place after starting. Add stationary textured surfaces at different depths, away from people and objects. Wait for all three to report ready under Fixed camera benchmark. At most 120 world points with local SIFT descriptors per device persist in private calibration storage, scoped by user, room and rig version. Treat descriptors as sensitive. They are excluded from experiments.

Record 60 s each with the board visible, partially covered, removed and returned precisely to the tape marks. Measure a second known length and height at each stage. Compare metric error against the known dimensions. Keep view-specific scale multipliers separate from physical error. Move a cup, walk by and vary lighting separately, then deliberately move one mount. Log warnings and recovery time. Lack of support pauses the whole group. Three consistent new poses, depth variation and held-out matches are needed for session-only pose recovery. Other cameras keep their poses. Check tape distances again after movement. The matrix uses saved poses. Recalibrate before trusting a new mount. To roll back, restore the mounts and board, turn the flags off and restart fixed mode.

## Geometry and diagnostics

GridBoard origin is the top-left corner of marker 0 as printed. Board axes point right, down the page and into the paper. World coordinates in metres are (board x, measured height − board z, board y). The origin on the floor is directly below marker 0. The floor is Y=0. OpenCV cameras are right/down/forward. PnP maps board to camera. Camera-to-world is board-to-world times inverse(board-to-camera). Stored rotation and translation are world-to-camera. Three.js uses world positions unchanged and camera basis (right, −down, −forward).

Fixed mode undistorts both model inputs and detector inputs together. Calibrated K uses OpenCV pixel centres at integer coordinates. Full-frame resizing maps c to (c+0.5)×scale−0.5. The mapper samples at half-integers, so its principal point is (c+0.5)×scale. The network removes mixed-aspect padding before this conversion. Fixed mode ignores DA3 poses and focal estimates. DA3 optical-axis depth is scaled per view by the median ratio of measured ray-plane depth to prediction inside the board hull. At least 35 confident interior samples and relative median absolute deviation ≤0.06 are required. Cross-view residual is the median relative 3D separation at epipolar-consistent SIFT matches. Eight or more matches with residual above 0.15 reject a round. Missing matches leave that check unavailable. Matches can concentrate entirely on the board. Scale change tracks raw DA3 unit changes, not a measured world displacement.

- Online uses Watch's 15-second window. Receiving uses 5 seconds. Capture sequence and timestamp are unavailable for legacy live previews. Age uses server receipt time. Placement and tracking reflect the last solve. Tracking requires a visible track attributed to that camera.
- Mesh contribution counts retained triangles per device in the **published** mesh, including older keyframes. A redundant view can be placed and yield zero triangles. Check all three values. Alignment in handheld mode is a batch error relative to range, not a per-camera metric position error.
- Fixed global scale is 1 because its keyframes are already in metres. Look at individual depth scales. Handheld up and floor are in native map coordinates. Handheld scale uses object votes or a 1.6 m median-distance assumption. Both modes show detected slab heights, even when a detected table claims the slab.
- Raw scan and Model share the object overlay. Use the checkboxes to see camera bodies, viewing frusta, axes, a ground grid, slab outlines and object boxes. Fixed placement checks nearby level triangles even outside the tabletop height band. Weak support evidence preserves measured elevation. Nearby people inhibit snapping. Independent rays can reconcile unique, confident item detections. Held items, similar items and occlusion remain difficult.

## Private debugging and replay

Recording defaults to zero. Only local development supports it. Get consent and clear the test area of people and private content. **Debug inputs show everything in view**, separate from Watch's saved memories. Set SPACE_RECORD_ROUNDS=20 and SPACE_RECORD_MODE=fixed (or handheld) in backend/.env and restart. Only the first session records, with a 60-round and 512 MiB cap per process. Stop the backend and restore zero afterwards. Recordings stay under ignored backend/data/space-recordings. Keep them private and remove them after analysis. Never publish them.

From backend with the same thresholds and cached DA3 weights run

```sh
.venv/bin/python -m scripts.replay_space data/space-recordings/<id> --inspect
.venv/bin/python -m scripts.replay_space data/space-recordings/<id>
```

Use the same directory on two revisions. Each NPZ contains input bytes (rectified in fixed mode), source, detections, available placed depths/confidences/K/poses, world transform, tracks, slab coordinates in room axes, heading and optional rejection reason. Inspection does not load weights. Replay re-runs geometry with saved detections, not Watch or YOLO. Compare placement, support heights, object positions and triangle counts. This is input replay, not deterministic time simulation. Runtime-dependent keyframe scheduling, detector settings and GPU differences can affect results. Failed frames before the solver are not captured.

## Physical acceptance log

These are targets. Software tests do not satisfy them.

- [ ] Record board dimensions and lens centres relative to the origin using a plumb line and tape. Record three pairwise distances and table height independently. Prefer floor calibration for the independent tabletop test.
- [ ] Set a stationary item on the table at measured X/Z. Include a second elevated item. Save the handheld baseline, then start the fixed rig with the same mounts. Confirm exactly three placed cameras, fresh sequences, and nonzero mesh triangles from all three. Verify visible item camera IDs separately.
- [ ] Compare each measured camera vector and pairwise distance with the reported vectors and distances. Require ≤0.10 m error. Compare fitted tabletop top and independently measured height within 0.05 m. Check the base Y of the supported item against the physical support within 0.05 m.
- [ ] Observe at least 60 s and log every 5 s, including scale, residual, item ID and position. Require stable placement, no duplicate item, walls or tables in both views and no forced grounding of elevated or held items. Test several distances away from the board.
- [ ] Cover the board, move one mount and rotate one phone in separate trials. Confirm updates pause and recover only with compatible valid observations. Recalibrate before continuing. Return to handheld and check Watch, live preview, search and ordinary capture.

## Single fixed camera with a screen

Start Recall as above with the local 3D model and detector enabled. Use the same
server and user on both devices. On the phone open `/station`, set Advanced →
Environment ID to `solo`, role to `camera_a`, enable **Part of a fixed rig** and
start watching in landscape. Keep this tab visible. Reserve `solo` for one phone.
On a computer open **3D space → Single fixed** (`/space/single`).

1. Display the ChArUco image on a flat screen, optionally fullscreen. Avoid glare.
   Hold each pose still until a fresh frame arrives and press **Capture**. Change
   distance and tilt, covering all four corners. At least 12 distinct captures
   must pass the same lens checks as the multi-camera workflow. Numerical drafts
   expire after seven days without an update. Keep the same browser, role, lens,
   orientation, resolution and zoom. Recalibrate if any optical settings change.
2. Once RMS appears, mount the phone facing the scene. The screen can be removed.
   Wait for a new frame, then use **Build 3D**. Drag to orbit and pinch or scroll
   to zoom. **Live updates** requests a new surface after each completed render.
   Pause to inspect. If Station goes offline, a displayed mesh is a past snapshot.
3. The screen supplies relative checker geometry for lens calibration only. DA3
   infers depth per frame. Visible surfaces are in camera coordinates with median
   depth normalized to one. No metric scale, world pose, hidden surfaces or
   multi-view fusion are inferred. Each refresh replaces the previous surface.
   This does not promote a three-camera profile or switch the shared mapping mode.
