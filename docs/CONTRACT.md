# City API contract

Read from the Test Runner's public docs (`http://localhost:12027/docs`, "Byte City API" version 1) and its API reference (`http://localhost:12027/API.md`) on 1 January 2027. This answers the questions in [V2 §2](../plan/V2.md#2-what-the-city-api-allows).

**Source:** the published API docs, and runs of all eight problems on the official Test Runner on 1 January. Behaviour marked "check in a run" is still unproven.

## Answers to the V2 questions

| Question | Answer |
|---|---|
| Idempotency key? | Yes, an optional `Idempotency-Key` header, documented on **start an action only**. "If the bank recognises a key it has already seen, you get the first action back." The wording is conditional, so do not assume every bank honours it. Reusing a key for a different request gives `409 KEY_REUSED` |
| Can we read status? | Yes: `GET` run (with its cases), action and freeze. `LIST_REQUESTS` lists the freeze requests the banks received in a case |
| Replay and cursor? | `GET /v1/runs/{run}/inbox?after=n` returns every event after number `n`, in order |
| What identifies a run? | Only `run_id`. Event number `n` is unique inside a run. `RUN_STARTED` carries `starts_at`, `ends_at` and `seconds_per_minute`. Nothing in the docs tells two different `R-1` runs apart, so V2's internal run ID is needed |
| How long do actions take? | See the action table. `ready_at` in the answer is exact |
| How long does a temporary freeze last? | Not in the API docs. Look in the bank documents. `FREEZE_LAPSED` reports an expiry |
| The nine ask values? | `TRANSACTION_ID`, `AMOUNT_AND_TIME`, `RECIPIENT`, `PAYMENT_PROOF`, `ONE_TIME_CODE`, `RECENT_ACTIVITY`, `POLICE_REPORT`, `HOW_IT_HAPPENED`, `SOURCE_OF_MONEY` |
| What does an unconnected bank return? | Account: `view: LIMITED` with `account_id`, `bank`, `type`, `opened`, `monthly`, `own_freezes`. Transfers: tonight's only, with `dealt_before` in place of `other` and `memo` |
| Freeze rejection reasons? | See the rejection table |
| Case outcomes, and reopening? | `RECOVERED`, `PARTIAL`, `LOST`, `REJECTED`, `DUPLICATE`, `RELEASED`, `RELEASE_REFUSED`. Closing is final, and a watch ends with its case. One exception: "a closed case accepts actions again while one of its freezes is under review" |
| Money type? | Integers, in whole taka |
| Rate limits? | 10 requests a second for each run, and 10 a second for bank documents outside a run. Over that: `429 SLOW_DOWN` |

Bank IDs confirmed: `BCB`, `DOEL`, `NEON`, `OHB`, `SKY`. The API reference confirms the account prefixes `BC-`, `DW-`, `NB-`, `OH-` and `SK-`.

## Requests

Base path `/v1`, with `Authorization: Bearer <CITY_KEY>` on every request.

| Method and path | Use |
|---|---|
| `GET /documents?issuer=&format=&limit=&offset=` | Library before a run. 20 a page, 50 at most; follow `next` |
| `GET /documents/{document}/file` | A document's PDF |
| `POST /runs`, `POST /runs/{run}/stop` | Start and stop. Organizers only on the Evaluator. Two active runs at most |
| `POST /runs/{run}/banks/{bank}/connect` | Send back `token`. The clock starts when every bank that sent one is connected |
| `GET /runs/{run}` | City time, status (`JOINING`, `RUNNING`, `ENDED`), messages, cases |
| `GET /runs/{run}/inbox?after=` | Replay events |
| `GET /runs/{run}/documents` | Documents as they stand in this run, with `withdrawn_at` |
| `GET /runs/{run}/actions/{action}` | `result` is `null` until the action finishes |
| `GET /runs/{run}/freezes/{freeze}` | `STARTING`, `ACTIVE`, `UNDER_REVIEW`, `LAPSED` or `RELEASED` |
| `GET /runs/{run}/files/{file}` | A caller's PDF |
| `GET /runs/{run}/transfers/{transfer}` | One transfer. `CASH` can stand in place of an account |
| `GET /runs/{run}/accounts/{account}` | Owner, age, balance, up to 7 monthly totals, and freezes, including those from an earlier shift |
| `GET /runs/{run}/accounts/{account}/transfers?from=&to=` | Newest first, 200 at most. Use `from` and `to` for older ones |
| `POST /runs/{run}/messages/{message}/reply` | Answer with no case. Takes no city time |
| `POST /runs/{run}/cases` | Open a case with one or more `message_ids` |
| `POST /runs/{run}/cases/{case}/messages` | Add one message. A message belongs to one case only |
| `POST /runs/{run}/cases/{case}/actions` | Start an action. Answers `202` with `action_id` and `ready_at` |
| `POST /runs/{run}/cases/{case}/close` | `outcome`, `message_to_caller`, `report_to_bank`, `evidence` |

## Actions

| `type` | City minutes | Fields besides `type` |
|---|---|---|
| `WATCH_ACCOUNT` | 1 | `account_id`, `minutes` (5 to 30) |
| `ASK_CALLER` | 5 | `info`, optional `message_id`. Without it, the first caller is asked |
| `REQUEST_FREEZE` | Usually 6 | `account_id`, `amount`, `basis`, `evidence`, and `channel: NIGHT` only if the document asks for it |
| `CONFIRM_FREEZE` | 3 | `freeze_id`, `basis`, `evidence` |
| `RELEASE_FREEZE` | 2 | `freeze_id`, `reason`, `evidence`. No amount field |
| `ESCALATE` | 8 | `account_id`, `amount`, `evidence`. When approved, returns an `evidence_id` |
| `SEND_CODE` | 1 | `account_id`. Returns the registered `phone` and the `code`. Then ask for `ONE_TIME_CODE` |
| `LIST_REQUESTS` | 1 | None |

**Evidence IDs:** `TX-` transfer that reached the account, an account ID already looked up in this run, `ST-` caller statement, `AP-` approval, `F-` caller file. Evidence lasts the whole run, but statements and police reports count only in the case of the caller who gave them. The first message (`MSG-`) is not a statement.

**A freeze result** has `freeze_id` and `kind`. `renewed: true` means that the bank extended an earlier temporary freeze, so it is not new money.

**An `ASK_CALLER` result** is `AVAILABLE`, `LATER` or `NONE`. After `LATER`, a `CALLER_UPDATE` follows if the caller gets it.

## Rejections

| `reason` | Meaning |
|---|---|
| `BASIS_INVALID` | That document doesn't allow this, or isn't in force |
| `EVIDENCE_MISSING` | The bank's rule needs other evidence |
| `POLICE_REPORT_REQUIRED` | The amount needs a police report file |
| `OVER_LIMIT` | More than the bank allows in one request |
| `WRONG_CHANNEL` | `channel` is missing or not wanted |
| `DUPLICATE_REQUEST` | This bank takes no second request for this account in this case. Seen at BCB. DOEL accepts a second one and freezes twice |
| `INSUFFICIENT_BALANCE` | Not that much unfrozen money in the account |
| `FREEZE_ENDED` | The freeze has already ended |

## Errors that change what we do

| Answer | Meaning | Our response |
|---|---|---|
| `503 BANK_UNAVAILABLE` | "The request did not happen" | Safe to send again |
| `504 BANK_TIMEOUT` | "May or may not have worked". It returns no `action_id` | Mark `unknown`, keep the amount reserved, settle it first. Look for the action in the run's case list |
| `409 MESSAGE_IN_CASE` | Includes the `case_id` that has it | Settles an unanswered "open case" |
| `409 CASE_CLOSED` | Already closed | Settles an unanswered "close case" |
| `403 BANK_NOT_CONNECTED` | Only a connected bank can do this | Don't retry. Freeze requests still work there, according to the overview |
| `409 RUN_NOT_STARTED` | Lookups and writes wait for the clock | Connect every bank first |
| `409 RUN_FINISHED` | Reads still work | Stop acting, keep the records |

## Events

Sent to our one URL with the same bearer key. Without a `200` within 5 seconds, the event comes again every 5 seconds. Every event has `run_id`, `n`, `kind` and `at`.

`BANK_JOINED`, `RUN_STARTED`, `MESSAGE`, `ACTION_RESULT`, `CALLER_UPDATE`, `TRANSFER_SEEN`, `FREEZE_LAPSED`, `RULE_CHANGE`, `RUN_ENDED`, `CONNECTION_CHECK`

`CONNECTION_CHECK` is outside any run. The docs' example uses `run_id: R-0` and `n: 0`, so a repeat may look like a duplicate. Just answer 200.

## What this means for the design

V3 holds the current rules. These notes explain where they come from.

- **Unknown freeze (V2 §5):** resend with the same key, but confirm with `LIST_REQUESTS`, because the key is only honoured "if the bank recognises" it.
- **Partial release (V2 §7):** `RELEASE_FREEZE` takes no amount. Releasing only the unsupported part would mean releasing and freezing again, which leaves a gap.
- **End of run:** a freeze that is still temporary or under review at the end "doesn't count". Confirm or release before `ends_at`.
- **Closing:** it is final, and a temporary freeze still lapses afterwards. Settle temporary freezes before closing. `FREEZE_LAPSED` is not sent for freezes that end with the run.
- **Release from another case:** `FREEZE_NOT_FOUND` says "no freeze with this id in this run", so freezes are looked up by run. Check in a run whether a different case may release one.
- **Rate limit:** 10 requests a second for each run needs a limiter shared by all workers, with freezes ahead of lookups.
- **SIM change:** accounts at connected banks show `sim_changed`. V2 §7 used it as support for a theft claim. V3 does not, because CN-02 §4 says that alone it is not a sign of fraud. It only makes a one-time code worthless for 72 hours.

## Seen in a run

All on the official Test Runner.

- The same `Idempotency-Key` returned the first action for a freeze at DOEL and at BCB, also after that action had finished.
- The same freeze without a key was accepted again at DOEL, as a second freeze. BCB answered `DUPLICATE_REQUEST`.
- A freeze request still in progress when a `RULE_CHANGE` withdrew its document was rejected with `BASIS_INVALID`. Freezes already placed under it went to `UNDER_REVIEW`.
- A complaint's own case can release a freeze from an earlier shift. A second release gives `FREEZE_ENDED`.
- At a bank that is not connected, looking up one transfer shows both accounts.
- `monthly` lists only months with activity, so a gap means that the account slept.
- **The balance still includes frozen money.** With 20,000 frozen, the account showed 20,000 and could pay out only the other 540.
- A freeze under `NB-M03` is permanent at once. `GET` freeze and account show it straight away.
- **After `504 BANK_TIMEOUT` the request can have worked and still be invisible.** `GET` run did not list the action and no `ACTION_RESULT` came. `LIST_REQUESTS` showed it, and the freeze later stood in the account's `freezes`.
- **A temporary Neon freeze ended after 20 city minutes,** although NB-C14 says 30.
- **The City's clock can fall behind real time.** In one run it lost more than a real minute while the computer was busy. Ask `GET /runs/{run}` for `at`, and never count on from the start alone.
- A rule change can come minutes before the end of a run. Freezes under the old rule then need `CONFIRM_FREEZE` again, and a closed case accepts it.
- An extended freeze keeps its ID and its amount.
- `LATER` can mean 40 minutes. The police report came as a `CALLER_UPDATE` with a PDF.
- A freeze at Skyline took 14 city minutes. At the other banks it took 6. `ready_at` is right each time.
- A new freeze can show as `STARTING` for a moment after its result says `ACCEPTED`.
- Event numbers have no gaps, and each run has its own `ends_at` (23:55 in `test-1`, 00:05 in `test-3`).
- **Windows:** port 9000 can be reserved by the system, and a server then fails with `EACCES`. Port 3000 works.

## Check in a run

- Whether NEON, OHB and SKY honour `Idempotency-Key`, and whether any bank does after a `504`
- The remaining questions in [V3 §2](../plan/V3.md#2-what-the-city-api-allows)
