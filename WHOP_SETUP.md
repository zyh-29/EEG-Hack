# Recall memberships on Whop

Every account starts with a free trial of everything, then keeps a smaller Free
plan unless it pays for Home or Business. Whop handles payment, renewals and
cancellation; the backend listens to Whop webhooks and unlocks the app per plan.

| | Free trial | Free | Home | Business (for stores and warehouses) |
|---|---|---|---|---|
| Price | $0 for 3 days, no card | $0 forever, no card | $9.99/mo | $49.99/mo |
| Cameras (Station, webcams, IP), questions, history | Unlimited | Unlimited | Unlimited | Unlimited |
| Search | By meaning | Keywords only | By meaning | By meaning |
| My items, alerts | Yes | – | Yes | Yes |
| 3D room, export, multiple rooms | Yes | – | Yes | Yes |
| Theft detection | Yes | – | – | Yes |
| Guide-me (path to the searched item, on camera and in the 3D room) | Yes | – | – | Yes |

People are blurred on every plan. Monthly billing only.

- A new account starts the trial on its first request (`TRIAL_DAYS`, default 3).
- When the trial ends, the account drops to Free (`FREE_TIER_ENABLED`, default
  true). Features outside Free answer 402 `upgrade_required` with
  `required_tier: "home"` (or `"pro"`) and the app shows an upgrade banner.
- With `FREE_TIER_ENABLED=false`, the old behavior applies: every API call except
  `/api/billing`, `/api/account` and `/api/health` returns 402 `plan_required`,
  and the frontend shows a lock screen with "Pick a plan".
- Home users who open a Business feature get 402 `upgrade_required` with
  `required_tier: "pro"` and an upgrade banner.
- If a membership is cancelled or stops renewing, the account goes back to Free
  (or locks, with the Free plan off).

## How it works

1. Plan page → **Choose Home / Business** → `POST /api/billing/checkout` creates a Whop
   checkout configuration for the plan, tagged with `metadata.recall_user_id`.
2. The browser goes to Whop's hosted checkout (`purchase_url`); the card is
   entered there.
3. Whop sends `membership.activated` (and `payment.succeeded`) to
   `POST /api/billing/webhook`. The backend checks the signature, reads
   `recall_user_id` from the metadata and the plan id, and stores the
   membership. The Plan page polls after returning from checkout.
4. Renewals, cancellations and failed payments arrive as `membership.updated`;
   when the status is no longer `active`/`trialing` the app locks.
5. If a webhook can't reach the laptop, paste the `mem_...` id on the Plan page:
   `POST /api/billing/sync` fetches it from the Whop API directly.

## What to create in Whop

Use **sandbox.whop.com** for the demo (test card 4242 4242 4242 4242, any future
date, any CVC), then repeat on whop.com for real payments.

1. **Product "Recall"** with two recurring monthly plans, no Whop free trial
   (the trial is handled by Recall, without a card):
   - Home $9.99/month
   - Business $49.99/month
   Copy each plan id (`plan_...`). Archive any older plans.
2. **API key.** Dashboard → Developer → Create API key (create checkout
   configurations, read memberships).
3. **Webhook.** Dashboard → Developer → Create webhook:
   - URL: `https://<public backend address>/api/billing/webhook`
     (for a laptop: `cloudflared tunnel --url http://localhost:8000` or `ngrok http 8000`)
   - API version v1; events: `membership.activated`, `membership.updated`,
     `payment.succeeded`.
   - Copy the signing secret (`ws_...`).

## backend/.env

```
WHOP_API_KEY=...
WHOP_WEBHOOK_SECRET=ws_...
WHOP_COMPANY_ID=biz_...
# Sandbox while testing; remove the line for live payments
WHOP_API_BASE=https://sandbox-api.whop.com/api/v1
WHOP_PLAN_HOME_MONTHLY=plan_...
WHOP_PLAN_PRO_MONTHLY=plan_...
TRIAL_DAYS=3
FREE_TIER_ENABLED=true
FRONTEND_URL=http://localhost:3000   # where Whop sends the buyer back
```

Optional: `BILLING_ENFORCED=false` turns the lock and plan gates off;
`BILLING_DEV_OVERRIDE=false` hides the demo buttons (they only ever appear
outside production).

## Demo script (2 minutes)

1. New account: the banner shows "Free trial, 3 days left"; everything works,
   including theft detection.
2. Plan page → Demo → **End trial now**: the account is on Free. Cameras and
   questions still work; the 3D room and alerts show an upgrade banner.
3. Choose Home → pay on Whop with the sandbox test card → back on Recall the
   Home features unlock; theft detection now asks for Business.
4. Upgrade to Business the same way; open "Manage or cancel on Whop" to show the
   membership lives on Whop.

**Who is it for:** people who lose everyday things (Home), and shops that want
theft detection and guided item finding (Business). **How it makes money:** $9.99/mo
Home and $49.99/mo Business memberships sold through Whop, after a no-card trial;
the Free plan keeps people around until they need more.
