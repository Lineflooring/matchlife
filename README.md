# MATCHLIFE

**The match-3 fruit puzzle where lives are traded between players.**

Swap fruits, clear level goals (collect fruit, break vases, beat the crates and ice),
climb the Garden Trail, earn **Life Tokens** on boss levels — then sell those lives to
other players in the marketplace and **keep 50% of every sale** (the platform keeps the
other 50%). Lives regenerate slowly (30 → 45 → 60 minutes within a day), so impatient
players buy, skilled players earn.

- Endless procedurally generated levels, harder every level (more fruit types, vases, crates, ice, fewer moves)
- Specials: match 4 = rocket, match 5 = rainbow color bomb, L/T = bomb — and swapping two specials together fires mega combos
- Rankings (Top Players, Top Earners), personal records, day streaks, daily quest, referral tokens
- Mascots (Foxy, Bunny, Panda), synthesized sound effects and music (WebAudio, no audio files)
- **Installable PWA**: add it to the home screen and it opens full-screen like a native app

## Architecture

```
Browser (PWA)                Netlify                       External services
┌────────────────┐   HTTPS   ┌──────────────────────┐
│ index.html     │ ────────► │ Static hosting        │
│ sw.js (shell   │           │ netlify/functions/    │ ──► Supabase (Postgres, REST)
│ cache)         │ ◄──────── │  state / action       │     players, listings,
│ manifest       │           │  create-checkout      │     transactions, progress
└────────────────┘           │  stripe-webhook       │ ──► Stripe (TEST mode)
                             └──────────────────────┘     Checkout + webhook
```

- **Front-end**: one self-contained `index.html` (no build step). If the functions are
  unreachable it automatically falls back to a full local simulation (localStorage)
  with the exact same rules, so the game is always playable.
- **Functions**: Node serverless functions in `netlify/functions/`. All economy rules
  (regen timing, 50/50 split, token grants) are enforced **server-side**.
- **Database**: Supabase. The browser never talks to Supabase directly; functions use
  the service role key server-side. RLS is enabled with no public policies.
- **Payments**: Stripe Checkout in **TEST mode**. Card data goes straight to Stripe —
  it never touches this app or its servers. The webhook credits lives after payment.

## PWA

- `manifest.webmanifest`: name MATCHLIFE, `display: standalone`, portrait, theme
  `#0b0b1a` (matches the neon dark UI).
- Icons in `/icons`: 192, 512, 512 maskable, and a 180px Apple touch icon — a glowing
  heart-life with a strawberry leaf on the game's dark background.
- `sw.js`: caches the app shell (stale-while-revalidate) for fast repeat opens.
  Economy API calls and Stripe are never cached.
- In-game install hint: Android uses `beforeinstallprompt`; iOS shows the
  Share → "Add to Home Screen" instructions.

## Setup (Tiago's steps, in order)

### 1. Supabase (database)
1. Go to https://supabase.com and create a new project named **matchlife** (any region, e.g. US East).
2. Open **SQL Editor → New query**, paste the whole content of `supabase/schema.sql`, and click **Run**.
3. Open **Project Settings → API** and copy: Project URL, the `anon public` key, and the `service_role` key.

### 2. Stripe (TEST mode)
1. Reconnect the Stripe connector if asked, and make sure you are in **Test mode**
   (toggle in the Stripe dashboard — test keys start with `sk_test_`).
2. Product **MATCHLIFE Lives** — ALREADY CREATED in test mode on 2026-12-01
   (product `prod_VjNY1IR4XNTn1K`), with four one-time prices:
   - Life x1 **$1.49** → `price_1UhunqKEv2cDrBLRpGNSIcSM`
   - Pack 3 **$3.99** → `price_1UhunrKEv2cDrBLRTnP9hNIn`
   - Pack 5 **$5.99** → `price_1UhunrKEv2cDrBLRGGiU0A8h`
   - Pack 10 **$9.99** → `price_1UhunsKEv2cDrBLRCONZIlwF`
   (Same IDs are pre-filled in `.env.example`.)
3. **Developers → API keys**: copy the test secret key (`sk_test_...`).
4. Webhooks come in step 4, after the Netlify URL exists.

#### TEST Payment Links (created 2026-12-01, test mode only)

One Stripe Payment Link per price, for testing card checkout on the static
GitHub Pages build (no server functions needed). The game's card-buy buttons
open these links in a new tab (see `PAYMENT_LINKS` in `index.html`).
**They do NOT credit lives automatically** — a Payment Link carries no player
id, so automatic crediting still needs the Netlify functions + webhook below.

- Life x1 **$1.49** → https://buy.stripe.com/test_eVqdRaei49Dp9wu5sR4sE00
- Pack 3 **$3.99** → https://buy.stripe.com/test_4gMdRab5S7vhbEC3kJ4sE01
- Pack 5 **$5.99** → https://buy.stripe.com/test_5kQ8wQ6PC16TcIG8F34sE02
- Pack 10 **$9.99** → https://buy.stripe.com/test_4gMeVegqcg1NcIG9J74sE03

Pay on those pages with the Stripe test card **4242 4242 4242 4242**,
any future date, any CVC. No real money moves in test mode.

### 3. Netlify (hosting) — one click
[![Deploy to Netlify](https://www.netlify.com/img/deploy/button.svg)](https://app.netlify.com/start/deploy?repository=https://github.com/Lineflooring/matchlife)

1. Click the button (or go to Netlify → Add new site → Import from GitHub → pick `matchlife`).
2. Build settings are already in `netlify.toml` — just deploy.
3. **Site settings → Environment variables**, add:
   - `SUPABASE_URL` — from step 1
   - `SUPABASE_ANON_KEY` — from step 1
   - `SUPABASE_SERVICE_ROLE_KEY` — from step 1 (server only, never in code)
   - `STRIPE_SECRET_KEY` — test key from step 2
   - `STRIPE_WEBHOOK_SECRET` — from step 4
   - `STRIPE_PRICE_LIFE_X1`, `STRIPE_PRICE_PACK_3`, `STRIPE_PRICE_PACK_5`, `STRIPE_PRICE_PACK_10` — price IDs from step 2
   - `SITE_URL` — your Netlify URL, e.g. `https://matchlife-xxxx.netlify.app`
4. Redeploy once after setting the variables (Deploys → Trigger deploy).

### 4. Stripe webhook
1. Stripe dashboard (Test mode) → **Developers → Webhooks → Add endpoint**.
2. Endpoint URL: `https://YOUR-SITE.netlify.app/.netlify/functions/stripe-webhook`
3. Event: `checkout.session.completed`.
4. Copy the endpoint's **Signing secret** (`whsec_...`) into the Netlify env var
   `STRIPE_WEBHOOK_SECRET` and redeploy.

### 5. Test the full flow
1. Open the site, play to level 3, earn a Life Token, sell it (guided first sale).
2. In the Market, buy a pack with the **💳 Card** button.
3. Pay with the Stripe test card: **4242 4242 4242 4242**, any future date, any CVC.
4. You return to the game and the webhook credits the lives (check Wallet → History
   for the "Stripe purchase" entry, and Stripe → Payments to see the test payment).

## Local development

```bash
npm install            # installs the stripe SDK for the functions
npx netlify dev        # serves the site + functions at http://localhost:8888
```

Without `netlify dev`, just opening `index.html` also works — the game detects the
missing backend and runs the full local simulation.

## Security notes

- No card data ever reaches this app: Stripe Checkout hosts the payment page.
- The service role key and Stripe secret exist only as Netlify env vars.
- `.env` is git-ignored; only `.env.example` (placeholders) is committed.
- Life/token balances live in the database and are only changed by server functions,
  so editing the app on the phone cannot mint lives.
