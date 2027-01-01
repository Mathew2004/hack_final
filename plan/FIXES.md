# Fixes to build in

The fake City and the real bank documents showed that parts of V3 did not match the banks. V3, [AGENTS.md](../AGENTS.md) and [docs/CONTRACT.md](../docs/CONTRACT.md) are corrected. This list is for whoever writes the code. Tick a point when its check passes.

Check all four rules at once, after `git pull`. It takes about 80 seconds. The [README](../server/fake-city/README.md) explains the one-time setup.

```bash
node --env-file=.env server/fake-city/run.js fixes --logs
```

All five points are built. `fixes` passes without a failure.

## Rules

- [x] **1. DOEL needs several requests above 50,000** (V3 §7E, §8). DW-C11: "One request may freeze up to 50,000 Tk. For more, send separate requests."
  - *Was:* one try for each account, so 70,000 of 120,000 stayed unprotected.
  - *Build:* keep "limit for one request" and "more requests allowed" in the reviewed rule, not in the code. Cut the authorized amount into parts. Each part has its own key and reservation. BCB stays at one request, with approval above 100,000.
  - *Check:* story `doel-120k` saves 120,000.

- [x] **2. Anyone may report a theft** (V3 §7A, AGENTS rule 8). CN-02 §2.2: "Anyone may report a theft from someone else's account."
  - *Was:* the caller had to own the account, so a daughter was refused and the thief kept the money.
  - *Build:* check ownership for releases and private details only. For a report, check the payment itself. A caller who does not own the account hears only that the report was received and what to do next. Someone who claims another person's account as their own is still refused.
  - *Check:* story `daughter-calls` saves 45,000 and shows no `leak`. Story `someone-elses-transfer` stays without a freeze.

- [x] **3. A SIM change is not a sign** (V3 §7D). CN-02 §4: "A recent SIM change alone is not a sign of fraud."
  - *Was:* it could be the second sign that made a freeze permanent.
  - *Build:* record it, never count it. It does one thing: for 72 hours, a correct one-time code proves nothing.
  - *Check:* story `new-sim-honest-seller` ends without a freeze.

- [x] **4. Resend a freeze only with the same key** (V3 §5). On the official runner, DOEL froze the money twice when the key was missing. With the key, it returned the first freeze.
  - *Was:* V3 already checked first and sent the same key. Only its reason was wrong: it expected every bank to refuse a second request.
  - *Build:* save the key with the action before sending. After a timeout read `LIST_REQUESTS`, then resend with that key. Two equal requests to DOEL can both be real, so count them.
  - *Check:* story `rich-account` holds 30,000 and shows no `double-freeze`.

## Bug

- [x] **5. Some event kinds get 503 for ever.** In `server/src/events/store.js`, `PRIORITY[event.kind] ?? 90` finds JavaScript's own names when the kind is `constructor` or `__proto__`. The save then fails, and the City would send the event again every 5 seconds. The City should never send such a kind, so this is minor.
  - *Build:* `Object.hasOwn(PRIORITY, event.kind) ? PRIORITY[event.kind] : 90`
  - *Check:* `npm run fake-city -- attacks` passes all 14.

## Good to know

- Only NEON has temporary freezes today. At the other banks a freeze is final at once, so one sign is never enough there. V3 §7E already says so.
- `npm test` skips 12 database tests when there is no database. `npm run test:db` runs them all.
