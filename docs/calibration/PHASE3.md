# Fixed camera Phase 3 handoff

Work branch **feature/fixed-camera-phase3**. Starting main was f90be894ed7730639e859195a7408c4fc9bc07a8. Subsequent main work through 446a140 concerned UI and theme changes. No deployment, production schema changes, merge to main or recorded camera inputs. See [setup and physical checklist A–G](README.md).

## Verified milestones

| Revision on feature/fixed-camera-phase3 | Scope |
| --- | --- |
| fcb2345 | Revisioned calibration recovery |
| 3f07a32 | Timing and synchronized groups |
| 10ad83f | Benchmarks, exports and guide |
| 295fd77 | Calibrated feature association |
| 41df9e3 | Background reference runtime |
| 45180f0 | Performance and paced tests |

Each revision was pushed and checked against GitHub's fetched branch. The follow-up here adds full-scene comparison, protects repeated geometric pairs, keeps completed timing visible during inference and provides a persistent download retry link. Backend tests passed 272 cases with one Starlette deprecation warning. Clock test, lint, TypeScript and production build passed. No live ML models were run.

## Changes and evidence

- **3A**. The calibration session used to live in the backend process. Numerical lens and pose observations now checkpoint separately from validated calibrations by user and environment. A matching device configuration and board, seven-day freshness and current UI revision guard recovery. A complete three-camera solve promotes atomically. SQLite was exercised, Supabase migrations 11 and 12 still need a test project. Legacy clients without a revision cannot detect stale edits. Restart the live mode after a backend restart.
- The live preview has no trustworthy capture time. Fixed analysis JPEGs now carry source session, sequence and clock data. Each phone takes the fastest three of five exchanges every 20 s, adds drift uncertainty and rejects jumps. Buffer defaults are five per device, 48 MiB combined, 2.5 s max age. Strict checks the largest pairwise corrected difference plus both uncertainty radii against 100 ms. Synchronized uses 200 ms. Best effort permits unknown clocks with receipt skew up to 200 ms and a static-scene warning. Browser capture is an estimate, with no hardware shutter synchronization. Lock all three tabs in the foreground. Group selection requires three compatible devices. Other app features continue during an outage.
- **3B**. Same-class centres can lie on different surfaces. RIG_MULTIVIEW=true uses corrected frames, calibrated epipolar checks and distinct SIFT features within masks or box interiors. Pair hypotheses, positive depth, angle, depth-edge rejection, robust point refinement and per-camera assignment constrain the horizontal correction. Weak support retains depth estimates. The current track score is separate from detector confidence. An item seen twice geometrically in four consecutive visible rounds, including now, can establish a lower bound on simultaneous same-label objects. Association remains greedy. Repeated textures or bad masks can still confuse it.
- **3C**. A calibrated pose alone cannot determine the scale of each new depth prediction. RIG_MARKER_FREE=true learns repeatable off-board landmarks in two successful board-visible rounds. With enough matches, a RANSAC pose fit, reserved reprojections and fresh landmark depths gate every following solve. Failure withholds the group while keeping previous geometry. A moved camera requires three consistent fits with 3D relief for session-only recovery. Saved poses and the tape matrix stay unchanged. Restoring the board and recalibrating is the rollback.
- **3D**. RIG_REUSE=true hashes the entire synchronized group and camera state. Exact repeats reuse a verified map for at most RIG_VERIFY_S (4 s by default). Changes, disconnects, session changes, failed solves, recording and reference learning force full work. Reuse does not advance validation age or item samples. Preview pressure can reduce JPEG quality and cadence only on the independent preview loop. The one-request-at-a-time Station analysis retains full resolution. Region-level updates and approximate image reuse remain deferred because small object changes may matter. All three flags default off.

## Reproduce

Use the development environment and test dependencies in the calibration guide. Run from backend with the active Python 3.12 venv.

~~~sh
python -m pytest -q
python -m scripts.compare_rig
python -m scripts.compare_fixed_scene
python -m scripts.stress_rig --seconds 1800 --period 3 --output /tmp/recall-endurance.json
python -m scripts.stress_rig --seconds 20 --period 1 --output /tmp/recall-before.json
python -m scripts.stress_rig --seconds 20 --period 1 --optimized --output /tmp/recall-after.json
~~~

From frontend with Node 22 run the clock test, lint, TypeScript and build.

~~~sh
node --experimental-strip-types --test scripts/clock.test.mjs
npm run lint
./node_modules/.bin/tsc --noEmit
npm run build
~~~

## Measured results and gaps

Local browser validation used three synthetic feeds, mock vision and temporary SQLite. A 1/12 lens draft survived refresh, navigation and tab closure after Check cameras. A return during page load needed a second click. Started strict mode, compared three mock lengths and started and stopped a benchmark. JSON and CSV downloads contained the same six rounds. Unit tests cover restart, incompatible configuration, stale revision, missing devices, clock bounds, overflow, invalid tape, known 3-4-5 m distances and export isolation. No phone synchronization distribution or tape accuracy is available.

[Association-only comparison](association.json) used 60 deterministic groups of two laptops per condition with supplied features and depth bias. Mean, median and P95 position errors fell from 44.1 / 39.3 / 91.9 mm to 8.7 / 8.4 / 14.5 mm. Mean consecutive displacement fell from 58.5 to 11.8 mm. Both matched 120/120 positions. Extra-count fraction was zero in both. Mean association time rose from 0.31 to 42.51 ms. The textureless case reverted to baseline depth and matched its errors. No duplicate-rate improvement demonstrated.

[Full fixed-round comparison](fixed-scene.json) used the same 12 groups of three rendered JPEG views and two stationary flat tablet targets with supplied masks, real SIFT, analytic plane depth with up to 4% local perturbation, tracker and support layout. Coverage counts one-to-one visible matches within 25 cm over 24 possible target-rounds, including the three-round display warmup. Baseline matched 14/24, experimental 18/24. Both showed zero extra-count rounds. On their respective matched samples, mean / median / P95 errors were 5.15 / 5.62 / 9.24 mm and 1.92 / 1.71 / 4.29 mm. Vertical MAE fell from 0.32 to 0.06 mm. Mean step fell from 2.69 to 0.70 mm. Mean processing grew from 1,033 to 1,236 ms. These tiny errors reflect synthetic geometry and supplied masks. Physical 10 cm position, 5 cm height and 10 cm camera-distance targets remain unverified.

The marker trial used one rendered textured plane, three perspectives, two learning rounds and four evaluation rounds (partial board, removed, removed at 82% brightness, returned). All twelve view scales were within 5% of the synthetic factor 2.8 after changing from 2.0. A separate synthetic 3D point test recovered 13 cm translation with 0.06 radians rotation, withheld the first two poses and requested recalibration after four total occlusions. No long-term marker-free drift distribution, live DA3 accuracy or false-positive rate from passing people was measured. Descriptor matches can fail on blank walls, reflections or a rearranged scene.

[Endurance and paired performance](performance.json) used three 1920×1080 JPEGs, analytic plane depth, real OpenCV geometry, an empty detector and in-process delivery. The wall-clock run lasted 1,801.3 s at a target 3 s interval. 524/527 rounds verified, two intentional offline ticks recovered, one additional stale-group rejection at tick 495 during heavy concurrent builds. The harness returned nonzero for that failure. Seven frame drops. Median / P95 processing 468 / 4,678 ms. Compressed pool peak 268,636 bytes. Peak process RSS rose from 112 to 397 MiB and plateaued from ~148 s through the final periodic sample. This high-water measurement cannot exclude slow leaks. The original run sampled git HEAD at export. The report identifies the start revision separately. The current harness records it at start.

Paired 20 s trials on 45180f0 offered the same 20 groups each, including two outage ticks. Baseline verified 18. Optimized verified 4 and reused 14. Average process CPU fell from 36.2% to 9.4%, median group time from 386.4 to 2.1 ms, P95 from 490.0 to 472.5 ms. Peak RSS 335.5 vs 234.3 MiB. Both ingested 3,166,450 JPEG bytes, dropped four frames, recovered and had max median-plane height error 0.0251 mm. No network reduction measured. Exact duplicates are unlikely with noisy sensors. No GPU, actual network throughput, object drift or real detector inference was measured. The 30-minute trial covered the baseline only.

CPU percentages are process time divided by elapsed time, so parallel work can exceed 100%. The dashboard shows process peak RSS and an accepted analysis payload rate over ten seconds, excluding HTTP overhead and preview. Decode includes rectification and re-encoding. Detection includes recognition and outline work. Fusion includes the remaining solver work. Capture-to-result uses the oldest corrected capture when available. Use observed physical errors, coverage, update lag and drift in A–G to decide whether to enable any experimental feature.
