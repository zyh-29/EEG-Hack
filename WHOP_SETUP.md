# Recall memberships on Whop

Recall has three plans. Whop handles payment, renewals and cancellation; the
backend listens to Whop webhooks and unlocks features per plan.

| | Level 1 · Free | Level 2 · Home | Level 3 · Pro / Shop |
|---|---|---|---|
| Price | $0 | $4.99/mo or $49/yr | $10.99/mo or $109/yr |
| Cameras | 1 (still) | 3 + phone-as-camera (Station) | Unlimited, incl. IP/RTSP |
| Objects watched | 3, picked by hand | 10, auto-detected | Unlimited |
| Questions | 2/day, 7/week | 5/day, 15/week | Unlimited |
| History | 3 days | 3 days | 1 week + export |
| Search | By name | By meaning | By meaning |
| My items, alerts | – | Yes | Yes |
| 3D room view | – | Yes (coming soon) | Yes (coming soon) |
| Theft check, multiple rooms, real AI answers, priority, team seats | – | – | Yes (coming soon) |

People are blurred in stored photos on every plan. Every number is a setting
(`TIER_FREE_*`, `TIER_HOME_*`, `TIER_PRO_*` in `backend/.env`; 0 = unlimited).

## How it works

1. Plan page → **Upgrade with Whop** → `POST /api/billing/checkout` creates a Whop
   checkout configuration for the plan, tagged with `metadata.recall_user_id`.
2. The browser goes to Whop's hosted checkout (`purchase_url`) and pays.
3. Whop sends `membership.activated` to `POST /api/billing/webhook`. The backend
   checks the signature, reads `recall_user_id` from the membership metadata and
   the plan id, and stores the membership. The Plan page sees the new tier within
   a few seconds (it polls after returning from checkout).
4. Renewals, cancellations and failed payments arrive as `membership.updated`;
   when the status is no longer `active`/`trialing` the user drops back to Free.
5. If a webhook can't reach the laptop, paste the `mem_...` id on the Plan page:
   `POST /api/billing/sync` fetches it from the Whop API directly.

Limits are enforced on the server: 402 `upgrade_required` responses carry
`required_tier`, and the frontend shows an upgrade banner.

## What to create in Whop (about 10 minutes)

Use **sandbox.whop.com** for the demo (test card 4242 4242 4242 4242, any future
date, any CVC), then repeat on whop.com for real payments. Sandbox and live
keys look the same; don't mix them.

1. **Account + business.** Sign up; this creates your business (`biz_...`).
   Students can claim credits at edu.whop.com/students.
2. **Product "Recall"** with four pricing options (plans), all recurring:
   - Home monthly $4.99, Home yearly $49
   - Pro monthly $10.99, Pro yearly $109
   Copy each plan id (`plan_...`). Yearly plans are optional.
3. **API key.** Dashboard → Developer → Create API key. It needs to create
   checkout configurations and read memberships (Admin works for a hackathon).
4. **Webhook.** Dashboard → Developer → Create webhook:
   - URL: `https://<public backend address>/api/billing/webhook`
     (for a laptop: `cloudflared tunnel --url http://localhost:8000` or `ngrok http 8000`)
   - API version v1; events: `membership.activated`, `membership.updated`
     (`membership.deactivated` and `payment.succeeded` are also handled if offered).
   - Copy the signing secret (`ws_...`).

## backend/.env

```
WHOP_API_KEY=...
WHOP_WEBHOOK_SECRET=ws_...
WHOP_COMPANY_ID=biz_...
# Sandbox while testing; remove the line for live payments
WHOP_API_BASE=https://sandbox-api.whop.com/api/v1
WHOP_PLAN_HOME_MONTHLY=plan_...
WHOP_PLAN_HOME_YEARLY=plan_...
WHOP_PLAN_PRO_MONTHLY=plan_...
WHOP_PLAN_PRO_YEARLY=plan_...
FRONTEND_URL=http://localhost:3000   # where Whop sends the buyer back
```

Optional: `BILLING_ENFORCED=false` turns all limits off;
`BILLING_DEV_OVERRIDE=false` hides the "Demo: switch without paying" buttons
(they only ever appear with `APP_ENV=development`).

## Demo script (2 minutes)

1. Free plan: ask two questions, the third shows the upgrade banner. Try a
   second camera or the Station page: blocked.
2. Plan page → Upgrade to Home with Whop → pay with the sandbox test card.
3. Back on Recall the badge flips to Home: Station works, objects are
   auto-detected, search by meaning, 3D room unlocks.
4. Open "Manage or cancel on Whop" to show the membership lives on Whop.

**Who is it for:** people who lose everyday things, and small shops that want
cheap shelf monitoring. **How it makes money:** $4.99/mo Home and $10.99/mo Pro
memberships sold through Whop.
