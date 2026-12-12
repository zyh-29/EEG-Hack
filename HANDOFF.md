# Handoff: Business mode and Simulators

Last updated 2026-12-12. Read this before working on business mode or the simulators.

## Status

| Branch | State |
|---|---|
| `main` | `f90be89`: the merge described below. Demo-ready and passes `tsc`, lint and `next build`. |
| `feature/business-mode` | Where new work goes. Same as `main` at `f90be89` until the detail pass below is merged. |

**Still running (not merged yet):** three agents doing a "realistic-ish detail" pass, each in its own worktree branch (`worktree-agent-*`).
1. **House rebuild.** Puts both floors at real heights and replaces the stairs (which currently look wrong) with real ones that connect to an opening in the upstairs floor. Adds windows, doors, roof, floor materials, detailed furniture and people with realistic proportions, and hides labels behind walls.
2. **Store models.** Detailed shoppers with carts and baskets, shelving with products, fridges, checkout lanes with belts, CCTV models.
3. **Warehouse models.** Workers in hard hats and vests, forklifts with masts, semi trucks, braced racks and wooden pallets. Also fixes the locate camera getting hidden behind tall racks.

When each finishes: merge it into `feature/business-mode`, run tsc, lint and `next build`, check the page loads, and ask the user before merging to `main`.

## What the product is now

Recall started as "find where things are" for homes. It now has two **modes**:

- **Home:** the original app (search, memories, my items, 3D space).
- **Business**, which is either:
  - **Store:** customer traffic, which aisle each item is in, a customer kiosk, and concealment alerts.
  - **Warehouse:** locate an item, current inventory, restock list.

Real CCTV isn't part of the demo, so every business feature is shown in a **simulator**: a drawn building that runs in the browser, opens in 3D and has a 2D toggle.

### Mode switch
- `frontend/src/hooks/use-app-mode.ts`: `useAppMode()` returns `{ mode, businessType, businessName, setMode }`.
  - With no login it uses localStorage (`recall.mode`).
  - When signed in it uses Supabase `user_metadata`: `use: "home" | "business"`, `business_type`, `store_name`. The old `use: "store"` is read as business/store.
- Sign-up and Account ask Home | Business, then Store | Warehouse (`components/auth/profile-fields.tsx`, `lib/profile.ts`).
- Navigation changes with the mode: `navFor(mode, businessType)` in `components/layout/nav.ts`.
- Demo switcher: `components/layout/mode-switcher.tsx`. It's on `/more`, and on `/account` when login is off.

### Simulators (`/simulator`)
Each sim keeps its logic in plain TypeScript, separate from drawing: seeded and deterministic, advanced with `tick(dt)`. A 2D canvas renderer and a three.js renderer both read that same state.

| Route | Code | What it shows |
|---|---|---|
| `/simulator` | `app/simulator/page.tsx` | Start page with three cards |
| `/simulator/store` | `components/simulator/store/` | "Demo Superstore": a Target-style big-box layout with no Target name, logo or colors. Departments, 8 cameras, shoppers, heatmap, aisle ranking, stock levels, "Find an item", concealment alarm, draw mode |
| `/simulator/store/kiosk` | `store/kiosk.tsx` | iPad-style customer search: department, aisle, stock, and the route from the entrance |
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

## Known issues (before the detail pass)
- **Untested:** 3D smoothness on the Mac's real graphics (agents only tested with software rendering in headless Chrome), real iPad touch, and dark mode on the store.
- **Store:**
  - Cameras see over shelves.
  - Shoppers can overlap each other.
  - During an alert, the view keeps following the person until a preset is pressed.
- **Warehouse:**
  - Stock drains fast on purpose, so the restock list always has items.
  - Reloading resets the sim; a drawn layout is kept.
- **House:**
  - The stairs and layout look wrong in "Both floors" (being fixed).
  - People vanish on the stairs (being fixed).
  - The snapshot in a search answer is a 2D crop.
- **All:** labels show through walls and racks (the house agent is fixing this for the house).

## Not built (outside the simulators)
- Real CCTV or RTSP onboarding in the UI. `backend/scripts/camera_feed.py` exists as a command-line script.
- Saved tracking of people across frames, which real traffic heatmaps would need.
- Real concealment detection from video, and push/SMS alerts.
- Item counts per product code (real inventory is a full/low/empty level per shelf).
