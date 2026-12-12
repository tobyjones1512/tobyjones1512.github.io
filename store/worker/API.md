# Licence API (for Mac app developers)

This is everything any Caffeine Media Mac app needs to check that the user has an active subscription. It is written so a
Claude session in an app repo can implement it directly. Replace `APP_ID` below with your app's id (`igroup`, `pigeon`, and so on). Nothing here needs a secret: the app never holds PayPal
or server keys, only a per-device token it is given after the user proves who they are.

- **Base URL:** `https://caffeine-store.tobyjones1512.workers.dev/api` (call it `API_BASE`; keep it in one constant so it can be moved to a custom domain later).
- **App id (`APP_ID`):** the key in `src/products.js`. Today: `igroup` (iGroup) and `pigeon` (Pigeon). New apps get their own id. It is the `app` value in the activation URL below.
- **One app per licence.** A licence only activates the app it was bought for: an iGroup licence cannot activate Pigeon, and a Pigeon licence cannot activate iGroup (the activation page answers "We could not find a purchase with those details").
- **Free download.** A product with `freeDownload: true` (Pigeon) can be downloaded by anyone at `GET {API_BASE}/download/free?product=APP_ID`, with no licence. Without a subscription that app is receive-only; the app must check `status` before it lets the user do the paid thing (sending, for Pigeon).
- **Plans.** A product can have several plans (Pigeon: weekly £5 with a 3 day trial, annual £25). The app never needs to know which: `status` answers the same for every plan.
- **Activation page:** `https://thecaffeinemediacompany.com/store/activate/`
- All responses are JSON. Requests with a body use `Content-Type: application/json`.

## How it works

1. The app has no licence token yet, or the server said the token is not active.
2. The app makes a random **session id** and opens the activation page in the user's browser.
3. On that page the user enters their email or download code and proves it is them with a £1 hold (released at once,
   never charged) through PayPal. The name on the PayPal account or card must match the purchase.
4. The page shows a **6 digit code**.
5. The user types the code into the app. The app sends session id + code to the server and gets back a **token**.
6. The app stores the token in the Keychain and from then on asks the server `active: true/false`.

## 1. Start activation (in the app, no network call)

Generate a session id: 16 to 128 characters from `A-Z a-z 0-9 _ -`. `UUID().uuidString` is fine. Keep it in memory (or
UserDefaults) until the user finishes.

Open: `https://thecaffeinemediacompany.com/store/activate/?app=APP_ID&session=<SESSION_ID>` (for example `?app=pigeon&session=...`)

```swift
let session = UUID().uuidString
var c = URLComponents(string: "https://thecaffeinemediacompany.com/store/activate/")!
c.queryItems = [URLQueryItem(name: "app", value: "pigeon") // your APP_ID, URLQueryItem(name: "session", value: session)]
NSWorkspace.shared.open(c.url!)
```

Then show a sheet with a 6 digit field, a hint like "Enter the code shown on the website", and an Activate button.
The code is valid for 10 minutes and only works with the session id that opened the page.

## 2. Redeem the code

`POST {API_BASE}/activate/redeem`

```json
{ "session": "<SESSION_ID>", "code": "123456", "device": "Toby's MacBook Pro" }
```

`device` is optional (max 80 characters, shown only to support). Use `Host.current().localizedName`.

Response is always HTTP 200 for a well formed request:

```json
{ "valid": true, "token": "…", "active": true, "activeUntil": 1798000000000 }
```
or
```json
{ "valid": false, "error": "That code is not right.", "attemptsLeft": 3 }
```

- On `valid: true`: store `token` in the **Keychain** (generic password, service = the app's bundle id), clear the
  session id, remember `activeUntil` (milliseconds since 1970) for display only, and unlock the app.
- On `valid: false`: show `error`. After 5 wrong tries, or 10 minutes, the session is dead: say
  "Start again" and go back to step 1 with a new session id.
- HTTP 400 means the request was malformed (code must be exactly 6 digits).
- A code works once.

## 3. Check the subscription (true / false)

`GET {API_BASE}/status?token=<TOKEN>`, or send the token as `Authorization: Bearer <TOKEN>`.
Prefer the header so the token does not end up in logs. `POST {API_BASE}/status` with `{"token": "…"}` also works.

```json
{ "active": true, "activeUntil": 1798000000000 }
```
```json
{ "active": false }
```

- `active: true`: the licence is paid up (or inside the 7 day grace period after a failed renewal).
- `active: false`: the subscription ended, was cancelled and the paid year is over, or the token is unknown (for
  example the user activated more than 5 Macs and this one was dropped). Lock the app and show an "Activate" button
  that restarts step 1. Do not delete the token until the new activation succeeds.
- HTTP 400 (`{"error":"Missing token"}`) only happens if the token was not sent.

### When to check

- On launch, and then at most **once every 24 hours** while the app is running (a timer or on becoming active).
  Cache the last successful answer and the time you got it.
- **Network errors, timeouts and 5xx are not "false".** If the call fails, keep the app unlocked and try again
  later. Only lock when the server explicitly says `"active": false`, or when you have not had any successful answer
  for **7 days** (an offline grace period). Show a gentle "Could not check your subscription" notice after 3 days.
- Do not call the status endpoint on every action. The server is cheap but rate limiting is not designed for that.

```swift
func checkSubscription() async -> Bool? {          // nil = could not check
    guard let token = Keychain.read("licenceToken") else { return false }
    var req = URLRequest(url: URL(string: "\(API_BASE)/status")!)
    req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    req.timeoutInterval = 15
    guard let (data, resp) = try? await URLSession.shared.data(for: req),
          (resp as? HTTPURLResponse)?.statusCode == 200,
          let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let active = j["active"] as? Bool else { return nil }
    return active
}
```

## App Sandbox

If the app is sandboxed, enable **Outgoing Connections (Client)** (`com.apple.security.network.client`).
No other entitlement is needed to open the browser.

## What the app should show

- Locked state: "Your <App> subscription is not active" with **Activate** (step 1), **Manage subscription**
  (opens `https://thecaffeinemediacompany.com/store/manage/?app=APP_ID`) and **Buy <App>**
  (`https://thecaffeinemediacompany.com/store/checkout/?product=APP_ID`; for Pigeon add `&plan=weekly` or `&plan=annual` to preselect a plan).
- **Check for Updates** can simply open the app's store page (`https://thecaffeinemediacompany.com/APP_ID/`) or `.../store/redownload/?app=APP_ID`.
- Unlocked: optionally show "Active until <date>" from `activeUntil`.
- Renewal, cancellation and re-download happen on the website, not in the app.

## Things that are true on the server

- A licence lasts until PayPal's next billing date: one paid week or year from the last payment, depending on the plan. PayPal charges and retries renewals. The server reads
  PayPal once a day, so a renewal, a cancellation made inside PayPal or a lapse can take up to a day to show up.
- After a failed renewal the app keeps working for 7 days.
- Cancelling on the website keeps the app working until the end of the paid week or year. Cancelling during a free trial ends access straight away.
- Up to 5 Macs can be activated per licence. Activating a 6th drops the oldest.
- If the plan has a free trial, the subscription is active during the trial and `activeUntil` is the end of the trial. Cancelling during a trial ends access straight away (`active: false`).
- Tokens do not expire by themselves. They stop being active when the subscription ends.

## Testing

Until the store is live in PayPal's live mode, the Worker runs against PayPal **sandbox**. Buy with a sandbox buyer
account from the PayPal developer dashboard, then run the activation flow above. Check:
1. Wrong code gives `valid: false` with `attemptsLeft`.
2. A correct code gives a token and `status` returns `active: true`.
3. A made-up token returns `active: false`.
4. With networking off, the app stays unlocked until the 7 day limit.
