# Caffeine Media store backend

Cloudflare Worker + D1 (SQLite) + R2 (app downloads). Sells Mac apps through PayPal Advanced
Checkout card fields. The static pages are in `/store/`. Card numbers only ever go to PayPal's
hosted fields, so this Worker and the site stay out of PCI card-data scope.

## What it does

| Flow | How |
| --- | --- |
| Buy iGroup (£10/year) | Card fields on `/store/checkout/`. The Worker creates an order (capture, card saved to PayPal's vault), captures it, stores the licence and a 12 character download code (`ABCD-EFGH-JKMN`). |
| Renewals | A daily cron charges the vaulted card (merchant initiated, `stored_credential` RECURRING). A failed renewal keeps the app working for 7 days while retrying daily, then the licence expires. |
| Re-download | `/store/redownload/`: enter code or email, card fields, Worker makes a £1 `AUTHORIZE` order, authorises it, **voids it (never captured)**, and compares the cardholder name with the one saved at purchase. Match = single use 10 minute download link. |
| App activation | The app opens `/store/activate/?app=igroup&session=<random 16-128 chars>`. Same £1 check. Match = a 6 digit code, valid 10 minutes, 5 tries, bound to that session. The app posts it to `/api/activate/redeem` and gets a device token. |
| Subscription check | `GET /api/status?token=...` returns `{"active": true}` or `{"active": false}`. |
| Cancel / resume | `/store/manage/` (same £1 check). Cancelling stops renewal; the app works to the end of the paid year. |

Name matching ignores case, accents, order, titles (Mr, Dr...), middle names and initials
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
npx wrangler r2 object put caffeine-downloads/igroup/iGroup.dmg --file ./iGroup.dmg
npm run db:init
npx wrangler secret put PAYPAL_CLIENT_SECRET
npx wrangler secret put RESEND_API_KEY
# edit wrangler.toml: PAYPAL_CLIENT_ID, PAYPAL_ENV, SITE_ORIGINS (and a custom domain/route)
npm run deploy
```

Then in `/store/config.js` set `enabled: true` and `api` to the Worker URL. That also reveals the
"Buy direct" button on the iGroup page. In the PayPal dashboard enable **Advanced Credit and Debit
Card Payments** and **Save payment methods** for the live app.

Add another app by adding an entry in `src/products.js` and a checkout page.

## Tests

- `npm test`: unit tests (name matching, codes).
- `npm run test:e2e`: runs the real Worker in `wrangler dev` against a mock PayPal (`test/mock-paypal.mjs`):
  purchase, vaulting, re-download, name mismatch, void of the £1 hold, activation codes, status, cancel,
  lockout, renewal, failed renewal, grace period and expiry.

## Emails (Resend)

Sent from `Caffeine Media <noreply@thecaffeinemediacompany.com>` through Resend: purchase receipt (with the
download code), renewal receipt, a reminder 14 days before each renewal, failed-renewal and
subscription-ended notices, and cancel/resume confirmations. Emails are best effort and never block a payment.
Before they will send, add and verify `thecaffeinemediacompany.com` in Resend (it gives you SPF/DKIM DNS records
to add), then `wrangler secret put RESEND_API_KEY`. Without the key the Worker just logs and skips them.

## Things to know before going live

- **Not yet run against real PayPal.** The mock follows PayPal's documented shapes, but sandbox testing is
  essential, especially: the response fields (`payment_source.card.name`, `last_digits`,
  `attributes.vault.id`), the merchant initiated renewal body in `src/paypal.js` (`chargeVaulted`), and
  whether UK cards need 3DS on renewals. PayPal's docs describe two JS SDK generations; the pages use the
  stable `paypal.CardFields` SDK (client id only).
- **The name check is a deterrent, not proof.** The cardholder name is typed by the buyer. Card issuers do
  not verify it, so someone who knows the buyer's full name and has any card could pass it. The £1 authorisation
  does prove the person has a working card.
- **PayPal Subscriptions API is not used.** It does not offer hosted card fields, so card-only subscribers
  could not use it. Instead the card is vaulted and the cron charges it yearly.
- Refunds, and revoking a licence, are manual: refund in PayPal, then
  `npx wrangler d1 execute caffeine-store --remote --command "UPDATE licences SET status='revoked' WHERE email='x@y.com'"`.
- The terms text on `/store/terms.html` is a starting point, worth a read by someone who knows UK
  consumer law.
