"""Snapshot PayPal's production component statuses for the status page.

paypal-status.com sends no CORS headers, so browsers can't read it directly.
This writes status/data/paypal.json, and only touches the file when a status
actually changes, so the scheduled workflow doesn't commit on every run.
"""
import json, pathlib, urllib.request, datetime

# PayPal component ids relating to payment processing.
IDS = [7, 17, 29, 27, 16, 19, 23, 30, 31006, 31007, 28005]
URL = 'https://www.paypal-status.com/api/v1/components'
out = pathlib.Path(__file__).resolve().parents[2] / 'status/data/paypal.json'

req = urllib.request.Request(URL, headers={'User-Agent': 'status-page-snapshot', 'Accept': 'application/json'})
with urllib.request.urlopen(req, timeout=30) as r:
    comps = {c['id']: c for c in json.load(r)['result']}

components = [{'id': i, 'status': (comps[i]['status'] or {}).get('production') or 'Unknown'} for i in IDS if i in comps]
if not components:
    raise SystemExit('No PayPal components found')

old = json.loads(out.read_text()) if out.exists() else {}
if old.get('components') == components:
    print('No change')
else:
    out.parent.mkdir(parents=True, exist_ok=True)
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    out.write_text(json.dumps({'changed': stamp, 'components': components}, indent=1) + '\n')
    print('Updated', out)
