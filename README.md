# Recall

**A search engine for the physical world.** A camera watches a space. When something is put down, picked up or moved, Recall saves a snapshot and remembers where each item is. Later you ask "where are my keys?" and it shows you the last place it saw them, with the photo.

- Stores can use the same cameras for **inventory**: mark shelves on a camera's view and Recall tells you what is running low.
- Detection runs on your own machine with YOLO-World, an open-vocabulary object detector. No cloud AI is used and nothing is sent anywhere.
- People are detected so they aren't counted as objects, and Recall never recognizes who they are. Saved pictures can show people who were in view.
- Storage is local SQLite plus image files by default, or Supabase.

```
frontend/   Next.js 16 (App Router), TypeScript, Tailwind v4
backend/    FastAPI, Pydantic, SQLite or Supabase, YOLO-World (ultralytics + PyTorch)
```

## Quick start (macOS)

You need **Python 3.12** and **Node 20+**.

```bash
# 1. Backend: one-time setup
cd backend
python3.12 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt
.venv/bin/pip install -r requirements-vision.txt   # detector, about 1 GB (PyTorch)
cp .env.example .env                                # defaults work as-is for local use

# 2. Frontend: one-time setup
cd ../frontend
npm install
cp .env.local.example .env.local
```

Run each command in **its own terminal tab** and leave both running:

```bash
# Tab 1: backend (http://127.0.0.1:8000, API docs at /docs)
cd backend && .venv/bin/uvicorn app.main:app --reload --host 127.0.0.1 --port 8000

# Tab 2: frontend (http://localhost:3000)
cd frontend && npm run dev
```

On the first start the backend downloads the detector weights (about 140 MB, into `backend/models/`) and the CLIP text model (about 340 MB). After that it starts in about 10 seconds. Wait for `YOLO-World ready` in the backend log.

## Live demo

Connect the Mac and the phones to the same hotspot, then run:

```bash
scripts/demo.sh
```

It starts the backend and the HTTPS website, waits for the models, compiles every page, keeps the Mac awake and prints the address for the phones. Ctrl+C stops everything. Run it again if the network changes, because the certificate is tied to the Mac's address.

Run through [docs/demo-checklist.md](docs/demo-checklist.md) beforehand.

**On a phone** Recall works like an app: tabs at the bottom, and it opens full screen from the home screen (Safari: Share → Add to Home Screen; Chrome: menu → Add to home screen). It follows the device's light or dark setting.

## Using it

1. Open **Camera → Watch**, type where the camera is ("Desk", "Hallway shelf"), and press **Start watching**.
2. The first analysis saves a **baseline** of what's in view.
3. Move something and hold still for about 2 seconds. It appears in **Changes**, and a frame is saved.
4. Ask **Search**: "where is my wallet?", "where did I leave my earbuds?"
5. **Cameras** lists every camera watching (see below). **Memories** shows every saved frame and what changed in it. Open one to see detections and the history of any object.

**Manual capture** (a second tab on the Camera page) takes a single photo, with an optional hand-typed label.

### Three fixed phone cameras

1. Use a private LAN or password-protected hotspot that permits device-to-device traffic. Keep the central computer and all three phones on that network. Use a controlled scene with consenting participants.
2. Complete the quick start above. Run FastAPI on `127.0.0.1:8000` in one terminal. Leave `NEXT_PUBLIC_API_URL` unset so each phone uses the Next.js same-origin proxy.
3. In `frontend/`, run `npm run dev:phone`. For phones that need a trusted local CA, supply the matching LAN-IP certificate using `npm run dev:phone -- --cert certificates/lan.pem --key certificates/lan-key.pem`. Follow the [certificate and network setup](docs/stage1-multi-camera.md#trusted-https-and-network).
4. On **each phone** open `https://<computer-lan-ip>:3000/station` in its normal browser. Grant camera access, choose **Back camera**, enter the same environment ID and give each phone its own role, `camera_a`, `camera_b` or `camera_c`. Name the cameras and tap **Start watching**.
5. Fix the phones at overlapping angles. Keep them powered, unlocked and on the station page. **Dim** darkens the UI. Backgrounding or locking a phone can suspend capture.
6. Open `/cameras` on the computer. Verify three online IDs and check the received and analyzed times. Click one preview for MJPEG live view. Only scene changes create memories.

The [Stage 1 guide](docs/stage1-multi-camera.md) contains the frame contract, measured results, limitations and physical acceptance checklist.

**A real CCTV or IP camera:** any RTSP or MJPEG stream works, including NVR channels and "IP camera" phone apps. Run one feed per camera from `backend/`:

```bash
.venv/bin/python scripts/camera_feed.py --source "rtsp://user:pass@192.168.1.50:554/stream1" \
    --id cctv-garage --name "Garage CCTV" --location "Garage"
# USB webcam on this computer: --source 0
```

The script sends one frame per second to the same endpoint the phones use, reconnects on its own, and never sends the stream password to Recall.

**Keeping the Recall computer up 24/7 (macOS):** keep it plugged in with the lid open, and run the backend through `caffeinate` so the Mac doesn't sleep:

```bash
cd backend && caffeinate -is .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Only changes are stored, so a quiet room uses almost no disk. Each camera is re-checked every 5 minutes (`WATCH_HEARTBEAT_SECONDS`). After a backend restart, each camera's first frame becomes its new baseline.

## Inventory (know what to restock)

Recall watches store shelves through your cameras and tells you when a product runs low or runs out.

1. Fix a camera in place so it sees the shelf, and start it (**Cameras**).
2. With a Business account (change it under **More → Account type**), open **Inventory → Add shelf**, drag a box around one product's place, name it and choose when it counts as low (30% full by default).
3. Take two photos from that card, in any order: one with the shelf **full**, one with it **empty**.

Each shelf then shows how full it is. Anything low or empty appears under **Restock now**, and every open Recall page shows an alert (a system notification if the tab is in the background).

```
newest frame per camera (every 2 s) ──▶ shelf changed? ──▶ someone in front? ──▶ DINOv2: each patch looks
                                         no: skip           yes: wait             like the product or the empty shelf?
                                              ──▶ level ──▶ 3 readings agree ──▶ ok / low / empty + alert
```

- **No false alarms from shoppers:** nothing is measured while a person stands in front, and one odd reading never changes a status.
- **Moved camera:** if the camera no longer sees the shelf, the card says so instead of reporting "empty".
- **It is a level, not a count.** A camera sees only the front row. Exact stock needs your sales and delivery data.
- **Accuracy:** 3% average error (8% at the 90th percentile) on 600 test images made from real shelf photos with a known number of products removed. It hasn't been measured in a real store yet.
- **Stored:** the two shelf photos (only the marked area, never with a person in front), the level and a log of changes.

Supabase users: apply `supabase/migrations/20261212000006_inventory.sql` first.

## Suggestions (Business: what to stock next)

For shops on the Business plan. Recall reads what the shop sells (the store simulator's shelves, or the products its cameras see plus your Inventory shelves) and works out what kind of shop it is. Then [String](https://usestring.ai) does the web work, with live browser tiles on the page:

- **Find Trending:** for each shelf category, one random, recent store list (Amazon Best Sellers, updated hourly; Movers & Shakers, the last 24 hours; Hot New Releases), opened by its known address. Recall keeps each list's top 20 and makes a random pick of 8, weighted toward products that fit: complements of your shelf score high, substitutes are penalised, things you already sell are left out. **Past week / Past month** ranks products Recall saw climbing in that window higher.
- **Find Restock:** for products with at least half their shelf sold, where to buy more (Buy) and in bulk (Wholesale, Alibaba by default), with your margin.

Buy and Wholesale links come from the list's own product link, or the best match on the store's own search page, within 15 s each; otherwise the card links to the store's search results. Setup in `backend/.env`: `STRING_API_KEY` (free credits with a .edu email at usestring.ai), optionally `ANTHROPIC_API_KEY` for sharper shop profiles and complement/substitute calls (otherwise rule-based), and `STRING_MAX_BROWSERS` (the free String plan allows 3). Open **Suggestions** in the sidebar (Business mode, Store), or the **Suggestions** button in the store simulator.

To see where a run spends its time against live String: `python scripts/time_suggestions.py` from `backend/` (saves `scripts/suggestions-trace.json`).

## 3D space (a live model of your surroundings)

Open **3D space** in the sidebar while at least one camera is watching. Recall turns the camera footage into one 3D model, in the style of a car's Autopilot display: scanned surfaces, clean models for furniture and items, and plain figures for people with their walking direction.

- **One camera** is enough. Walk around with a phone and the model grows as it sees more.
- **Several cameras** are matched into the same model when their views overlap; an object both see appears once. A camera that shares no view with the others is listed as **Not matched** instead of being placed at a guess.
- **Viewpoints:** orbit freely, look from the top, or look through any placed camera. **Surfaces:** plain model, real colors, or objects only.
- Click an object to see which cameras see it, its rough size, and its memories. Things no camera sees right now stay, faded, where they were last seen.

```
newest image per camera ──▶ YOLO-World (items + furniture + people)
          └──▶ Depth Anything 3: depth + camera poses ──▶ align to the map ──▶ verify the match
                                                  ──▶ place objects in 3D ──▶ merge across cameras ──▶ track
```

For three mounted phones, see [Fixed rig setup, printable A3 boards, diagnostics, replay and acceptance tests](docs/calibration/README.md). Fixed mode normally needs the shared board visible throughout. See the [Phase 3 handoff](docs/calibration/PHASE3.md) for optional background references, synchronization, measurements and synthetic results. Handheld remains the default.

**What things look like:** each item is traced exactly (MobileSAM, 39 MB, downloaded on first use), not just boxed. That gives its true angle, size and main color. Books, keyboards, remotes, wallets and tablets also show a straightened picture of their own top, and monitors their screen. ID cards, passports and anything touching a person get no picture. It all stays in memory. `SPACE_OUTLINES=false` turns this off.

Things that stay put are treated as landmarks. Each has one estimated place that every sighting refines (a Kalman filter), and close, clear sightings count more than distant ones. A sighting only updates a thing it could plausibly be, given how uncertain both are. If sightings keep landing elsewhere, the thing has been moved and its place follows.

The first visit downloads the geometry model (Depth Anything 3 Small, Apache 2.0, 137 MB, checksum-verified). It all runs on your machine, only while the page is open. The mesh stays in memory. Validated rig calibration is stored, and local debug recording is off by default. People are cut out of the scanned surfaces. Turn the feature off with `SPACE_3D=false`.

**How accurate is it?** Measured against ground truth on two TUM RGB-D office sequences with one walking camera: camera position typically 5-10 cm off (median) over 2-5 m, sizes and distances within about 20%, 91-99% of images placed. Unrelated rooms were never matched in 147 tries. It is weaker when a phone walks far from a fixed camera: on a fast out-and-back walk only 62% of its images were placed, and the rest of the time it shows as Not matched. Sizes come from recognized things of known size (laptops, mugs, keyboards), so with none in view the scale is only a guess, and the page says so. Keep views overlapping, well lit and steady.

**One copy of each thing:** an item found somewhere new was moved, so its model moves; a second one doesn't appear. Things you own one of (phone, keys, wallet, laptop, your My items) exist once. Common things (books, mugs, keyboards) exist once per place. Two that are in view at the same time are two. Nothing stands inside anything else: what overlaps is moved to the nearest free spot.

**From a search:** **Show me where** on a result opens this page, flies to the item and follows it if it has moved. The model only knows what cameras have seen since it was started, so if the item isn't in it yet the page says so instead of pointing somewhere wrong.

**Shelves:** products from Inventory appear as panels where their camera sees them: green in stock, amber low, red out of stock, gray not measured yet. If the camera is moved or someone stands in front, the panel stays where it was.

## Teaching Recall your own items (My items)

The detector knows generic classes ("phone", "computer mouse") and often guesses wrong on small or similar-looking things: an AirPods case gets called a mouse, a white phone a book. **My items** fixes that for the things you actually lose:

1. Open **My items**, add an item (e.g. `wallet`) and take 3–5 photos of it from different angles, filling most of the frame. Upload works too.
2. From then on every detected box is compared with your photos using **DINOv2** (a local image-matching network, ~85 MB, downloaded once). A clear match renames the detection, so "computer mouse" becomes "airpods".
3. **Fix mistakes as you go:** open any memory, click the wrong observation and use **Wrong label? … is actually my …**. The sighting is relabelled and its crop is learned too.

A match needs similarity ≥ 0.50 and a 0.10 lead over your next item. On real frames this recognized 85% of sightings from 2 photos per item, with no wrong names and no false claims on other objects. Turn it off with `ITEM_RECOGNITION=false`.

### Check how well it recognises them

Take some new photos (one item in each, the way your cameras see it), sort them into one folder per item named as in My items, and add an `other` folder of things that aren't yours:

```bash
cd backend
.venv/bin/python scripts/check_recognition.py ~/Desktop/recall-check
```

It runs the same detector and matching rule as Watch mode and reports, per item, how many photos were named correctly, given another item's name, or missed. With at least 20 photos of your items and an `other` folder, it also says whether a different matching rule would do better. It only reads: nothing is saved or changed. If My items is empty it compares the photos with each other, which gives a higher score than real use. iPhone HEIC photos need exporting as JPEG first.

## Object journey

Click an item on the dashboard, or **See its journey** on a search result or memory, to follow it through the day: each place it stayed, how long, and a photo. A stop ends with "Gone by" only when a camera recorded the item disappearing. Recall follows items by name, so two mugs share one journey unless yours is taught in My items.

## Alerts

Click the bell (**Alert me**) on a search result or a My items card. While Recall is open in a browser, you get a toast, and a system notification if the tab is in the background, when that item **moves or disappears** on any camera. Allow notifications when the browser asks. Camera stations (`/station`) never show alerts.

## How detection works

```
camera ──1 frame/s──▶ motion check ──still 2 s──▶ YOLO-World ──▶ compare with last scene
       (tiny grayscale    (only when the                  appeared / moved / disappeared
        thumbnail diff)    scene changed)                  ──▶ save frame + sightings
```

- **Motion gate:** a 160×120 grayscale thumbnail, corrected for overall brightness, is compared with the previous frame and with the last analyzed frame. This costs almost nothing.
  - The detector runs only after the scene has changed and then stayed still, so a hand passing through is ignored.
  - It counts strongly changed pixels, not just the average change, so even an AirPods-sized item is noticed.
  - A one-pixel camera wobble doesn't count as motion.
- **Change detection:** detections are matched to the tracked scene by name and position. "Moved" needs a shift over 8% of the frame that also doesn't overlap the old box.
- **People:**
  - While someone is in view, hidden objects are not marked as gone.
- **Locations:** described from the box position ("Desk · lower left of the frame") plus the nearest other items. They are never invented.
- **Search:**
  - First by name and by each item's detector aliases ("earbuds" finds AirPods).
  - Then by meaning with the local CLIP text model ("spectacles" finds glasses). These matches are labelled "Matched by meaning".
  - A time in the question narrows it down: "where were my keys **yesterday**", "this morning", "last night", "in the last 3 hours", "on Monday", "last week". "**2 hours ago**" answers where the item was at that moment. Days follow the browser's time zone. If the item wasn't seen in that time, the answer says so and gives its last sighting.

### Tuning (in `backend/.env`; restart the backend after changes)

| Setting | Default | What it does |
| --- | --- | --- |
| `VISION_MODEL` | `yolov8x-worldv2.pt` | Sizes `s` / `m` / `l` / `x`: about 14 / 23 / 37 / 50 ms per analysis on M-series. `x` was the only one that told an AirPods case from a phone |
| `VISION_CLASSES` | 24 household items | What to track. `name=prompt one\|prompt two` gives one item several prompts |
| `VISION_CONFIDENCE` | `0.25` | Minimum confidence to record something |
| `VISION_CLASS_THRESHOLDS` | `airpods=0.2,keys=0.18,...` | Per-item overrides for small or hard objects |
| `PERSON_CONFIDENCE` | `0.3` | When something counts as a person (for occlusion) |
| `SEMANTIC_SEARCH` | `true` | CLIP meaning-based search fallback |
| `WATCH_MOTION_THRESHOLD` | `6` | Average pixel change (0–255) that counts as motion |
| `WATCH_CHANGE_PIXELS` | `15` | Strongly changed pixels (on a 160×120 thumbnail) that count as "the scene changed". This is what catches small items |
| `WATCH_HELD_MIN_CONFIDENCE` | `0` (off) | If raised, weak detections inside a person's box are ignored. This filters hands mistaken for objects, but also drops items you hold up |
| `WATCH_RETENTION_DAYS` | `0` (keep forever) | For 24/7 cameras: hourly, delete Watch frames older than this. Manual captures and each item's latest sighting are never deleted |
| `WATCH_SETTLE_SECONDS` | `2` | Stillness required before analysis |
| `WATCH_MOVE_THRESHOLD` | `0.08` | Shift (fraction of frame) that counts as "moved" |

Detection tips: point the camera at the surface where things get left, keep it fairly close (small items like AirPods need to be more than about 40 pixels across), and use steady light.

Set `VISION_MODE=mock` to run without the detector and its 1 GB install. Only manual labels are stored in that mode, and the UI says so.

## Storage modes

- **`STORAGE_MODE=local`** (default): SQLite at `backend/data/recall.db`, with images under `backend/data/frames/`. Delete that folder to start fresh.
- **`STORAGE_MODE=supabase`**: Supabase Postgres plus Storage.
  1. In the Supabase dashboard **SQL Editor**, run the files in `supabase/migrations/` in order. With the Supabase CLI, run `supabase db push` instead. They create the tables, indexes, the `updated_at` trigger, owner-only row-level-security policies, and the private `recall-frames` bucket.
  2. Set `SUPABASE_URL` and `SUPABASE_SECRET_KEY` in `backend/.env` (dashboard → Project Settings → API Keys → secret key), then `STORAGE_MODE=supabase`.

  The secret key is used **only by the backend**; never put it in the frontend. Images stay private, and the browser gets short-lived signed URLs. The migrations were checked against Postgres 17 (re-runnable; cross-user links and other users' rows rejected). `user_id` isn't tied to `auth.users` yet; the first migration explains how to add that.

## Login (Supabase)

Off by default: everyone who opens Recall shares one local user. To require an account:

1. `backend/.env`: set `SUPABASE_URL`, `SUPABASE_SECRET_KEY` (needed to delete accounts) and `LOGIN_REQUIRED=true`.
2. `frontend/.env.local`: set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`.
3. Restart both. Every camera phone signs in too. This works with `STORAGE_MODE=local`: only accounts live in Supabase, pictures stay on the computer.
4. To keep what was saved before login existed, sign up, stop the backend and run `scripts/move_local_data.py --email <you>` from `backend/` (add `--apply` to do it).

In the Supabase dashboard:

- **Authentication → URL Configuration:** already set from `supabase/config.toml`: links in emails open `https://localhost:3000`, the address `scripts/demo.sh` uses on this Mac. Supabase never sends links to plain network addresses such as `https://10.0.0.5:3000`. Someone signing up on a phone can open the link (it confirms the account even though the page after it doesn't load), then sign in. A password reset link has to be opened on the Recall computer. For a hosted site, add its address.
- **Authentication → Emails → SMTP:** connect your own email sender. Supabase's built-in one only delivers to members of your Supabase organization, a few messages an hour. With your own sender, Supabase also allows custom emails, so they could carry a code to type on a phone.
- **Authentication → Sign In / Providers → Apple:** the Sign in with Apple button appears in Recall once this is on (needs an Apple Developer account).

For an App Store version, the app already has in-app account deletion, a privacy page at `/privacy`, password AutoFill and sign-up that asks for a name, email, password and home or store (phone is optional; App Review rejects required details the app doesn't need). Still to do for a submission: contact details on the privacy page, a demo account for App Review, revoking Apple's token when an account that uses Sign in with Apple is deleted, and memberships sold in the app, which must follow Apple's in-app purchase rules.

## Deploying (free)

Everything runs on free tiers:

| Piece | Where | Notes |
|---|---|---|
| Website | **Vercel** (Hobby) | Project root directory: `frontend` |
| Sign-in, database, saved frames | **Supabase** (Free) | 500 MB database, 1 GB storage; set `WATCH_RETENTION_DAYS` to stay under it |
| Backend (models, cameras, live view) | **Hugging Face Space** (Docker, CPU basic, free) | 2 vCPU / 16 GB RAM, about 1 s per analysis; sleeps after 48 h without requests |

With sign-in configured, the deployed backend only answers requests carrying a valid Supabase session token, and each user sees only their own data. The development user is never enabled in production.

**1. Supabase:** apply the migrations (asks for the database password), then in the dashboard set **Authentication → URL Configuration → Site URL** to your Vercel URL.

```bash
supabase link --project-ref <project-ref>
supabase db push
```

**2. Backend on Hugging Face:** create a Space (SDK **Docker**, hardware **CPU basic**, visibility **Public**: browsers can't call a private Space). In its **Settings → Variables and secrets** add:

| Name | Kind | Value |
|---|---|---|
| `SUPABASE_URL` | variable | `https://<project-ref>.supabase.co` |
| `SUPABASE_SECRET_KEY` | **secret** | the project's service role / secret key |
| `FRONTEND_URL` | variable | your Vercel URL(s), comma-separated |
| `WATCH_RETENTION_DAYS` | variable | e.g. `7` |
| `STOCK_CHECK_SECONDS` | variable | `5` (Inventory; saves the small CPU some work) |
| `SPACE_3D` | variable | `false` if live detection gets slow: the 3D page is heavy without a GPU |

Then publish the committed backend code (never `.env`, `data/` or models):

```bash
HF_TOKEN=hf_... scripts/deploy-hf-space.sh <hf-username>/<space-name>
```

The first build downloads the models into the image (about 10 minutes). The backend URL is `https://<hf-username>-<space-name>.hf.space`.

**3. Vercel:** in the project's environment variables set `NEXT_PUBLIC_API_URL` (the Space URL), `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` (public values), then redeploy. Phones open `https://<your-app>.vercel.app/station` and sign in; no certificates or same-Wi-Fi needed.

Never put the Supabase secret/service role key in Vercel or any `NEXT_PUBLIC_` variable.

## Tests and checks

```bash
cd backend && .venv/bin/python -m pytest -q
cd frontend && npx tsc --noEmit && npm run lint && npm run build
```

Backend tests use a scripted fake detector, so they run in under a second without PyTorch.

## Troubleshooting

- **"Address already in use"**: an old backend is still running. Run `pkill -f "uvicorn app.main:app"`, then start it again.
- **"Another next dev server is already running"**: only one frontend can run per folder. Stop the other one (Ctrl+C in its tab).
- **"Test mode: pictures are saved, but Recall doesn’t look for things in them"**: the backend is in mock mode or wasn't restarted after editing `.env`. Check `VISION_MODE=yolo_world`, then restart the backend.
- **"Cannot reach the backend"**: the backend tab isn't running, or it isn't on port 8000.
- **An item isn't detected**: try it in **Camera → Manual capture**. If it's small, move the camera closer, add prompts in `VISION_CLASSES`, or lower its value in `VISION_CLASS_THRESHOLDS`.

## Security notes

- `.env` files are gitignored. Only the `*.example` files are committed, and they contain no secrets.
- Dev auth, a fixed user ID with no login, works only when `APP_ENV` is `development` or `test` and `LOGIN_REQUIRED` is off. It defaults to off.
- Uploads are checked by their content (JPEG, PNG or WebP only, at most 10 MB, with a pixel limit).

## Memberships (Whop)

Every new account gets 3 days of full Business access with no card. After that the
app locks until the user picks a plan on Whop (the card is entered at Whop
checkout): Home $9.99/mo (everything except theft detection and guide-me, no
limits) or Business $49.99/mo (adds theft detection and guide-me, for shops).
Checkout, webhook-driven membership sync and the lock are enforced on the
server. See [WHOP_SETUP.md](WHOP_SETUP.md) for the plan table, what to create in
Whop and the `.env` settings. In development the Plan page can restart or end
the trial and switch plans without paying.

## Bilt (free with a Bilt Card, and Restock with Bilt)

Two things for Bilt members, built on the Bilt Member MCP and Bilt Checkout.

**Free with a Bilt Card.** On Plan (or Home), *Sign in with Bilt* opens Bilt's own
sign-in (OAuth 2.1 + PKCE). Recall then calls a read-only Bilt Card tool on the MCP.
If it shows a card, Home and Business are free for 30 days, renewed by every
successful check (*Check my Bilt card*). If the card can't be confirmed later, the
30 days run out as a grace period. Members without the card pay the normal price
through Whop and still see their points, home (lease/unit) and offers. A cardholder
who also pays on Whop gets a link to cancel it; Recall never cancels it for them.
*Demo: act as a Bilt Cardholder* (never in production) unlocks the same way for a
video, next to the honest result of the real check.

**Restock with Bilt** (House accounts, /restock and the house simulator's Restock
panel). Eight fast-used household items: milk, eggs, coffee, toilet paper, paper
towels, dish soap, trash bags and laundry detergent.
- Cameras: a pack's lifetime is the time from when it appears until it disappears
  (no sighting for 12 h). Recall averages lifetimes, predicts when the current pack
  runs out, and puts it in the cart with 2 days or less left. *Running low* puts it
  in by hand.
- Simulator: the family uses things up as you watch (one hour of house time is a
  day of use); 25% or less goes in the cart.
- You confirm the cart, Recall opens a Bilt Checkout hosted session (staging, test
  cards only) with an Idempotency-Key, and a session read confirms payment before
  anything is marked restocked. Prices are placeholders (`app/services/restock.py`).

Setup: fill the `BILT_*` lines in `backend/.env` (see `.env.example`). Tokens stay
in `backend/data/bilt.json` (owner-only); the Checkout secret never reaches the
frontend. Only read-only MCP tools are ever called: the account-changing ones
(reservations, classes, freezing the card) are refused in code.

### What Bilt is missing (the bonus answer)

- **Member-linked checkout.** Checkout is guest-only for the hackathon, so a Restock
  order isn't tied to the member and can't earn Bilt points. The API already has
  `integratorCustomerId` and account linking; opening it to partners would let
  household restocking earn points like rent does.
- **"Earn points on this order".** Neither the MCP nor Checkout has a call to credit
  points for a partner purchase, which is what would make Bilt the default way to
  pay for a home's running costs.
- **A partner card-ownership check.** Proving "this member has a Bilt Card" means
  reading the member's card account through the MCP and interpreting free text. A
  yes/no `is_cardholder` (with a status tier) would let partners offer card perks,
  like a free Recall plan, without reading balances or statements.
- **A product catalog in Checkout.** Line items are free text and our own prices;
  a merchant catalog with real SKUs and stock would remove the product-matching step.
- **Webhooks for hackathon partners.** Payment state is only confirmed by polling a
  session read, because webhook endpoints are registered at onboarding.
- **Refresh-token rotation clarity and a longer access window.** 15-minute tokens
  and 5-day refresh mean a home device signs the member out often; a long-lived,
  read-only scope for "card status" would fit background checks.
