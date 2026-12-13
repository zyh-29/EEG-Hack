# Handoff: Business mode and Simulators

Last updated 2026-12-12. Read this before working on business mode or the simulators.

## Status

| Branch | State |
|---|---|
| `main` | Everything: House and Business account types, the three simulators with the finished 3D detail pass, and the store kiosks. |
| `feature/business-mode` | Merged into `main` on 2026-12-12, most recently with the account types and the Business plan name. Keep using it for further business-mode work, and ask the user before merging again. |

Business-mode work happens in a separate worktree, `~/Documents/GitHub/EEG-Hack-business`. Autopush doesn't cover it, so push by hand.

Checked on the merged branch on 2026-12-12: `tsc`, lint and `next build` pass. In headless Chrome on the Mac's GPU (Apple M5, 1440x1000, default settings) all three simulators ran at 60 fps with no page errors, in the dark theme. The 2D/3D toggle, the staged concealment alarm and "Hide my keys" followed by a search all worked.

## What the product is now

Recall started as "find where things are" for homes. It now has two **account types** (`mode` in the code):

- **House** (`home` in the code): the original app (search, memories, my items, 3D space) and the house simulator.
- **Business**, which is either:
  - **Store:** customer traffic, which aisle each item is in, a customer kiosk, and concealment alerts.
  - **Warehouse:** locate an item, current inventory, restock list.

Real CCTV isn't part of the demo, so every business feature is shown in a **simulator**: a drawn building that runs in the browser, opens in 3D and has a 2D toggle.

### Account types
| | House | Business |
|---|---|---|
| Only here | My items, house simulator | Inventory, restock status and stock alerts, shelves in 3D space, Theft check, store and warehouse simulators |
| Featured plan | Home | Business |

Both have search, memories, cameras, 3D space and journeys.

- `frontend/src/lib/access.ts` says which pages belong to one type, and `components/layout/account-gate.tsx` shows "X is for Business accounts" on the others. Add new type-specific pages there and in `navFor`.
- The paid plan for businesses is called "Business". Its internal id is still `pro` (database, Whop settings, `WHOP_PLAN_PRO_MONTHLY`), so existing memberships keep working.
- This is only about keeping each app tidy: people choose their own type, and the backend doesn't check it.
- The store kiosk is open to everyone, because a tablet showing it has no account type set.
- `frontend/src/hooks/use-app-mode.ts`: `useAppMode()` returns `{ mode, ready, businessType, businessName, setMode }`. `ready` is false while prerendering, when `mode` is only a guess.
  - With no login it uses localStorage (`recall.mode`).
  - When signed in it uses Supabase `user_metadata`: `use: "home" | "business"`, `business_type`, `store_name`. The old `use: "store"` is read as business/store.
- Sign-up and Account ask House | Business, then Store | Warehouse (`components/auth/profile-fields.tsx`, `lib/profile.ts`).
- Navigation changes with the mode: `navFor(mode, businessType)` in `components/layout/nav.ts`.
- Account type switcher: `components/layout/mode-switcher.tsx`. It's on `/more`, and on `/account` when login is off.

### Simulators (`/simulator`)
Each sim keeps its logic in plain TypeScript, separate from drawing: seeded and deterministic, advanced with `tick(dt)`. A 2D canvas renderer and a three.js renderer both read that same state.

| Route | Code | What it shows |
|---|---|---|
| `/simulator` | `app/simulator/page.tsx` | Business: cards for the store and warehouse, its own kind first. House: goes straight to `/simulator/home` |
| `/simulator/store` | `components/simulator/store/` | "Demo Superstore": a Target-style big-box layout with no Target name, logo or colors. Departments, 8 cameras, shoppers, heatmap, aisle ranking, stock levels, "Find an item", concealment alarm, draw mode |
| `/simulator/store/kiosk?at=<kiosk id>` | `store/kiosk.tsx`, `store/wayfinding.ts` | iPad-style customer search: department, aisle, stock, and the route plus turn-by-turn steps from that kiosk. `at` says which kiosk the tablet is (`kiosk-entrance`, `kiosk-electronics`, `kiosk-apparel`, `kiosk-back`); without it, the first one. Kiosks are part of the store layout: shown in 2D and 3D, tap one to open it, add or move them in draw mode |
| `/simulator/warehouse` | `components/simulator/warehouse/` | E-commerce fulfillment center: receiving and shipping docks, pallet racks, forward-pick shelving, 50 products, pickers and forklifts, locate, restock list, restock orders that bring in trucks, draw mode |
| `/simulator/home` | `components/simulator/home/` | Average two-story house: family of 4 plus a dog, 25 everyday items, "Where are my keys?" search, "Hide my keys" demo button. Bedrooms and bathrooms are deliberately unwatched |

Files per sim:
- `engine.ts` / `sim.ts`: the simulation
- `render.ts` / `draw.ts`: 2D drawing
- `render3d.ts` / `scene3d.ts`: 3D
- `*-simulator.tsx`: the page UI and the single animation loop

## Decisions (from the user)
- **Scope:** it's a **working demo** to be shown within days. Core flows come before polish, and draw mode is the first thing to cut.
- **Cameras:** phones stand in for cameras in live demos, and simulators for the business features. No RTSP work.
- **Concealment alarm:** a loud alarm whose wording is **"Possible concealment"**, never "theft". Security can acknowledge it or dismiss it as a false alarm.
- **Vision:** no Claude or cloud AI in the app; vision stays local (YOLO-World).
- **Running the demo:** from the Mac with `scripts/demo.sh`.
- **3D:** every simulator opens in 3D with a 3D | 2D toggle. The user chose a "realistic-ish" look built in code, with no downloaded model files.

## Gotchas
- **Branch switches:** GitHub Desktop switches this checkout's branch mid-session. On 2026-12-12 it moved the checkout to `main` and a merge landed there. Check `git branch --show-current` in the same command as any merge or commit, and prefer worktrees for long work.
- **Autopush:** a Stop hook (`.claude/hooks/autopush.sh`, set in `.claude/settings.local.json`) commits and pushes the **current branch** at the end of every Claude turn. Stay off `main`.
- **Worktrees:** new agent worktrees have started from a stale commit. Run `git merge --ff-only feature/business-mode` first.
- **Worktree `node_modules`:** Turbopack won't follow a `node_modules` symlink that points outside the project. Use an APFS clone instead: `cp -Rc ../EEG-Hack/frontend/node_modules frontend/node_modules`.
- **Login on the user's site:** the dev site on port 3000 has Supabase login on. For headless screenshots, run your own `next dev` on another port without the Supabase env vars, which turns login off. Use your own Chrome profile and debug port, and never attach to a port you didn't start.
- **Siren:** the browser won't play the store siren until the page has been tapped or clicked once.

- **Flickering surfaces (3D):** two parts whose faces share a plane flicker through each other. Keep visible faces at least 0.01 units apart, and keep calling `fitNear` (`components/simulator/depth.ts`) each frame: it moves the near plane out with zoom, which is what keeps thin gaps stable from far away.
- **Repeating textures:** anything drawn across a tile's edge has to continue on the other side. Use `wrapped()` in `home/textures3d.ts` and `warehouse/textures3d.ts`.

## Known issues
- **Untested:** the siren's sound, real iPad touch, and 40 shoppers at once on the GPU.
- **Store:**
  - Cameras see over shelves, and shoppers can overlap.
  - During an alert the view follows the person until a preset is pressed. At 16x they can leave before you see them, so stage it at 1x.
  - The store detail agent ended before writing its report. Its diff was scanned and the result tested, but not reviewed line by line.
- **Warehouse:**
  - Stock status is a small tag on the rack beam, so it can't be read from the Overview preset.
  - Heavy goods are only stored on level 1, so forklifts rarely lift high.
  - Workers and forklifts keep their distance: they queue behind someone working, follow, give way (people to forklifts), and route around anyone standing still. Two meeting head-on in a one-cell aisle still squeeze past after 4 s.
  - Stock drains fast on purpose, so the restock list always has items. Reloading resets the sim; a drawn layout is kept.
- **House:**
  - People and the dog walk through furniture.
  - There are no ceilings in the cutaway, so pendant lights and the wall-side handrail look like they float.
  - The snapshot in a search answer is a 2D crop.

## Not built (outside the simulators)
- Real CCTV or RTSP onboarding in the UI. `backend/scripts/camera_feed.py` exists as a command-line script.
- Saved tracking of people across frames, which real traffic heatmaps would need.
- Real concealment detection from video, and push/SMS alerts.
- Item counts per product code (real inventory is a full/low/empty level per shelf).
