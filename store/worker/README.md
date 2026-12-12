# Caffeine Media store backend

Cloudflare Worker + D1 (SQLite) + R2 (app downloads). Sells Mac apps through PayPal's standard
buttons and PayPal Subscriptions. The static pages are in `/store/`. Buyers pay inside PayPal (PayPal account
or guest card), so this Worker and the site never see payment details.

## What it does

| Flow | How |
| --- | --- |
| Buy an app (iGroup £10/year, Pigeon £5/week or £25/year) | PayPal subscription buttons on `/store/checkout/?product=<app>` (and `&plan=<plan>`). After the buyer approves, the page tells the Worker, which reads the subscription from PayPal, records the licence and a 12 character download code (`ABCD-EFGH-JKMN`). |
| Renewals | PayPal charges and retries the yearly payment itself. A daily cron reads each subscription: a new payment extends the paid-until date, a failed one keeps the app working for 7 days, then the licence expires. Cancellations made inside PayPal are picked up the same way (within a day). |
| Re-download | `/store/redownload/`: enter code or email, pay-with-PayPal button, Worker makes a £1 `AUTHORIZE` order, authorises it, **voids it (never captured)**, and compares the buyer's name with the one saved at purchase. Match = single use 10 minute download link. |
| App activation | The app opens `/store/activate/?app=<app>&session=<random 16-128 chars>`. Same £1 check. Match = a 6 digit code, valid 10 minutes, 5 tries, bound to that session. The app posts it to `/api/activate/redeem` and gets a device token. |
| Subscription check | `GET /api/status?token=...` returns `{"active": true}` or `{"active": false}`. |
| Cancel / resume | `/store/manage/` (same £1 check). Cancelling pauses the PayPal subscription; the app works to the end of the paid year. |

The name compared is the PayPal account holder's name (verified by PayPal) or, for a guest card payment,
the name entered at checkout. Name matching ignores case, accents, order, titles (Mr, Dr...), middle names and initials
("J Smith" = "John Smith"), but needs at least two words and every word to line up.

Safeguards: 5 failed checks per licence per 24h locks it, 20 check attempts per IP per hour, activation
codes die after 5 wrong tries, download links are single use, the newest 5 activations are kept per licence.

## App API (for your Mac apps)

Base URL is wherever the Worker is deployed, e.g. `https://store-api.thecaffeinemediacompany.com/api`.

1. Generate a random session id (`UUID().uuidString` is fine) and open `https://thecaffeinemediacompany.com/store/activate/?app=igroup&session=<id>` in the browser.
2. Show a 6 digit field. When the user types the code, call:

   `POST /activate/redeem` with `{"session": "<id>", "code": "123456", "device": "Toby's MacBook"}`
   - success: `{"valid": true, "token": "...", "active": true, "activeUntil": 1798000000000}`. Store `token` in the Keychain.
   - failure: `{"valid": false, "error": "...", "attemptsLeft": 3}`
3. On launch and about daily: `GET /status?token=<token>` (or `Authorization: Bearer <token>`) returns `{"active": true|false, "activeUntil": ...}`.
   Treat a network failure as "keep working" for a few days, and only lock on an explicit `false`.

## Deploy

```bash
cd store/worker
npm install
npx wrangler login
npx wrangler d1 create caffeine-store        # copy database_id into wrangler.toml
npx wrangler r2 bucket create caffeine-downloads
npx wrangler r2 object put caffeine-downloads/igroup/iGroup.dmg --file ./iGroup.dmg --remote
npm run db:init
# Already ran an older schema.sql? Also run: migrations/002_subscriptions.sql, then migrations/003_plans.sql (same command, other file)

# Create the £10/year PayPal plan (once per environment) and copy the P-... id it prints
PAYPAL_CLIENT_ID=... PAYPAL_CLIENT_SECRET=... PAYPAL_ENV=sandbox node scripts/create-plan.mjs

# edit wrangler.toml: PAYPAL_CLIENT_ID, PAYPAL_PLAN_IGROUP, PAYPAL_ENV, SITE_ORIGINS
npx wrangler secret put PAYPAL_CLIENT_SECRET
npx wrangler secret put RESEND_API_KEY
npm run deploy
```

Then in `/store/config.js` set `enabled: true` and `api` to the Worker URL. Going live means a live PayPal
app (client id and secret), a new plan from `create-plan.mjs` with `PAYPAL_ENV=live`, and `PAYPAL_ENV = "live"`.

### Products and plans

`src/products.js` lists every app. Each has `plans` (for example Pigeon has `weekly` and `annual`), and each plan names the
Worker variable holding its PayPal plan id (`planEnv`). A purchase is accepted only if PayPal's subscription belongs to a plan
of that product, so one app's subscription can never buy another. The plan bought is stored on the licence (`licences.plan`;
NULL means the product's default plan). `/api/config` returns every plan with its price, interval, plan id and trial.
Checkout (`/store/checkout/?product=pigeon`) shows a plan choice when a product has more than one plan.

To add an app: add it to `src/products.js`, set its `PAYPAL_PLAN_*` variables in `wrangler.toml`, upload its DMG to R2,
add its name to `COPY` in `store/store.js`, a theme in `store/theme.js`, a card on `store/index.html`, and an option in the
app picker on the re-download and manage pages.

### Pigeon: first deploy

The PayPal plans already exist (weekly `P-20W56991FB0830505NMOJYEY` with a 3 day trial, annual `P-1J858507E90363303NMOJYQY`).

```bash
cd store/worker
# 1. wrangler.toml [vars] already holds both plan ids (PAYPAL_PLAN_PIGEON_WEEKLY and PAYPAL_PLAN_PIGEON_ANNUAL)
# 2. Add the plan column to the existing database (once)
npx wrangler d1 execute caffeine-store --remote --file=migrations/003_plans.sql
# 3. Upload the Pigeon DMG
npx wrangler r2 object put caffeine-downloads/pigeon/Pigeon.dmg --file ./Pigeon.dmg --remote
# 4. Deploy
npm run deploy
```


## Tests

- `npm test`: unit tests (name matching, codes, products and plans).
- `npm run test:e2e`: runs the real Worker in `wrangler dev` against a mock PayPal (`test/mock-paypal.mjs`):
  purchase, vaulting, re-download, name mismatch, void of the £1 hold, activation codes, status, cancel,
  lockout, renewal, failed renewal, grace period and expiry, plus a second product (Pigeon, weekly with trial and annual): the wrong app's subscription is refused, an iGroup licence cannot activate Pigeon and the reverse, and weekly licences skip the yearly reminder email.

## Free trials

If the PayPal plan has a trial cycle, the licence is active from the start and runs to PayPal's next billing
date (the end of the trial; after each payment it moves to the next yearly renewal). On the manage page, **Cancel
during a trial cancels the PayPal subscription outright and ends access immediately** (nothing was charged), while
cancelling after the trial pauses the subscription and the paid year keeps working. The checkout page reads the
trial length and price from the plan, so it always matches what PayPal will do. `scripts/create-plan.mjs` makes a
plan without a trial; add a trial cycle in the PayPal dashboard or the script if you want one.

## Emails (Resend)

Sent from `Caffeine Media <noreply@thecaffeinemediacompany.com>` through Resend: purchase receipt (with the
download code), renewal receipt, a reminder 14 days before each renewal, failed-renewal and
subscription-ended notices, and cancel/resume confirmations. Emails are best effort and never block a payment.
Before they will send, add and verify `thecaffeinemediacompany.com` in Resend (it gives you SPF/DKIM DNS records
to add), then `wrangler secret put RESEND_API_KEY`. Without the key the Worker just logs and skips them.

## Things to know before going live

- **Not yet run against real PayPal.** The mock follows PayPal's documented shapes, but sandbox testing is
  essential, especially the buyer name fields in the subscription (`subscriber.name`) and authorize
  (`payer.name`) responses, and `billing_info.last_payment.time`, which drives the paid-until date.
- **The name check is a deterrent, not proof.** For a PayPal account the name is verified by PayPal. For a guest
  card payment it is typed by the buyer and card issuers do not verify it. The £1 authorisation does prove the
  person controls a working PayPal account or card.
- Subscription changes made inside PayPal (buyer cancels, payment fails) reach the licence at the next daily
  sync, not instantly. There are no PayPal webhooks.
- Refunds, and revoking a licence, are manual: refund in PayPal, then
  `npx wrangler d1 execute caffeine-store --remote --command "UPDATE licences SET status='revoked' WHERE email='x@y.com'"`.
- The terms text on `/store/terms.html` is a starting point, worth a read by someone who knows UK
  consumer law.
