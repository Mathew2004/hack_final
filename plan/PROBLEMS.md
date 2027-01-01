# Golden Hour — Problems to resolve in V2

Review of [Claude's V2 plan](V2.md) against the [hackathon brief](../PROBLEM_RAW.md) and [project instructions](../AGENTS.md). These are design risks and proposed checks. The local Test Runner was unreachable during review, so API capabilities remain unverified.

## Status after checking against the City API

[V2](V2.md) was updated on 1 January 2027. The text below this table describes V2 **before** that update.

| # | Verdict | Result in V2 |
|---|---|---|
| 1 | Right | Answered by [CONTRACT.md](../docs/CONTRACT.md). Partial release does not exist, and V2 no longer assumes it |
| 2 | Right | Account roles come before ownership checks |
| 3 | Right | The caller's story no longer counts against the recipient, and related signs count once |
| 4 | Partly right | The range is now recorded. Stolen-first tracing stays, because a minimum of ৳0 must not block a freeze by itself |
| 5 | Right | Account and theft rows are locked before reserving |
| 6 | Right | An unknown action blocks only its own account and theft |
| 7 | Right | Two drafts must agree, otherwise no new freezes at that bank |
| 8 | Right | Provisional cases added |
| 9 | Partly right | Slow AI calls never blocked other cases, but deadlines are now explicit. The bank handshake still goes first, which the order below leaves out |
| 10 | Right | 24-message test saved in `server/eval/`. Scans are read on our server |
| 11 | Right | Portal starts with the backend, the runner moves to the VPS, and row-level security is optional |

**Also found in the contract:** only one freeze request for each account in a case, freezes take about 54 real seconds, and only confirmed freezes count at the end.

**First milestone:** Run one supported theft through investigation, freeze, and closure. Then run one false complaint and show why the system refused it. Both cases should have a persistent timeline, evidence, and estimated LLM cost.

## P0 — Resolve before automating freezes

### 1. Several actions depend on unverified API features

[V2 §2](V2.md#2-what-the-city-api-allows) lists open questions, but later sections assume partial releases, balance information, and ways to settle unanswered requests.

- [ ] Read the [runner docs](http://localhost:12027/docs). Record request shapes, evidence types, time units, approval rules, release options, replay behavior, and retry guarantees in `docs/CONTRACT.md`.
- [ ] Document how to distinguish a reused `R-1` from a restart of the same run. Include what unconnected banks expose.
- **Check** — Demonstrate a handshake, lookup, action result, and case closure against the runner. Record unsupported operations and their fallbacks.

### 2. Ownership checks can reject a real victim

[V2 §7A](V2.md#7-fraud-decisions) asks whether the caller owns the account they mention. A victim may mention both ends of a transfer.

- [ ] Extract the source, recipient, and account under dispute separately. Verify ownership of the affected source for theft reports and the frozen account for release requests. Use verified transfers to investigate recipients without disclosing their private data.

> আমি BC-123 থেকে NB-456 এ ৫০ হাজার টাকা পাঠিয়েছি। আমাকে প্রতারণা করা হয়েছে।

Here the caller must own `BC-123`. The recipient is `NB-456`. Extract these roles before checking permissions.

| Intent | Required verification |
| --- | --- |
| Report stolen money | Ownership of the affected source account |
| Request release | Verified ownership of the frozen account |
| Investigate recipient | Supported transaction relationship and applicable access rules |
| Ask personal account details | Authorization over that account |
| Ask opening hours | No account ownership required |

- **Check** — A caller who owns A can report a payment from A to B, but cannot obtain B's private records or request release on B's behalf.

### 3. A claim or correlated signals can trigger an unjustified freeze

[V2 §7](V2.md#7-fraud-decisions) counts a scam story as one sign against the recipient. One sign can trigger a temporary freeze. Rapid forwarding and splitting can also describe a single legitimate supplier payment.

- [ ] Assess the theft claim, amount attributable to the theft, recipient involvement, and urgency separately. Require independent support for recipient involvement. Record counterevidence and uncertainty.
- [ ] Treat urgency as a reason to investigate faster. Apply the current bank policy and evidence requirements before any hold.

**Merchant example.** An online shop receives a customer's payment and immediately pays several suppliers. Rapid forwarding and splitting both describe that single payout pattern. V2 could count two signs and freeze the merchant. Group related signs under one evidence category and record reason codes for each independent finding.

**False complaint example.** A customer makes a legitimate payment, claims deception, and supplies the real transfer ID. V2 counts the story as one sign against the first recipient, enough to consider a temporary freeze. The ID verifies the payment. The allegation still needs corroboration before a hold.

| Dimension | Question |
| --- | --- |
| Theft confidence | Was the original transaction genuinely fraudulent? |
| Fund attribution | How much stolen money could be here? |
| Recipient involvement | How likely is this account connected to the criminal operation? |
| Urgency | How soon could this money disappear? |

**Suggested decisions.** First establish the amount that the evidence supports holding. If none can be attributed, continue investigating without a freeze. For any hold, require independent evidence of involvement, the current policy, its required proof, and any necessary approval. These examples guide judgment and leave room for other combinations.

| Theft confidence | Involvement | Urgency | Suggested action |
| --- | --- | --- | --- |
| High | High | High | Freeze |
| High | Medium | High | Temporary freeze if permitted |
| High | Low | Low | Watch and investigate |
| Medium | High | High | Seek evidence and monitor |
| Low | Any | Any | Avoid freezing |

- **Check** — Compare a fabricated complaint about a real transfer, an honest shop paying suppliers, and a documented scam with rapid onward transfers. Explain what changed the decision in each case.

### 4. Mixed balances make the money trail uncertain

[V2 §7C](V2.md#7-fraud-decisions) assumes stolen funds leave first. If an account has ৳100,000 of legitimate funds, receives ৳10,000 stolen, then sends ৳10,000, the outgoing payment could contain anywhere from ৳0 to ৳10,000 of the stolen funds.

- [ ] Use stolen-first tracing to find possible destinations. Label uncertain attribution in decisions and the money map. Track each theft's remaining allocation across splits, merges, loops, and cash-outs.

After the transfer A still holds ৳100,000. The stolen-first assumption assigns the full ৳10,000 to B, but A could have paid entirely from legitimate funds.

| Measurement | Amount |
| --- | --- |
| Minimum possible stolen money transferred | ৳0 |
| Maximum possible stolen money transferred | ৳10,000 |
| Attribution confidence | Uncertain |

When the pre-transfer balance and its composition are known, calculate the local bounds for one outgoing transfer.

```text
maximum = min(transfer amount, tracked stolen funds)
minimum = max(0, transfer amount - legitimate funds available)
```

Use the upper bound to select accounts to monitor. Preserve dependencies between branches across hops. Adding independent upper bounds can count the same funds twice. Record the range and the independent evidence supporting any freeze.

- **Check** — In the example, the system cannot count the same ৳10,000 as fully recoverable at both accounts. A return transfer must not increase the original loss.

### 5. Two cases can reserve the same balance

[V2 §4](V2.md#4-event-path-and-speed) serializes jobs by case. Two victims can have separate cases involving the same destination.

- [ ] In one database transaction, lock the relevant account and theft allocation rows, check holds and outstanding reservations, then reserve funds and save the planned action. Commit before the network call. Confirm whether the City's available balance already excludes holds.

```text
Victim A ── ৳50,000 ──┐
                       ├── Criminal Account X
Victim B ── ৳40,000 ──┘

Available balance = ৳60,000
```

Both workers could read ৳60,000 and reserve a combined ৳90,000. Linked cases make this shared-account scenario especially important. Use the same reservation protocol for every worker.

```text
BEGIN
  Lock the relevant account reservation row
  Read existing holds and reservations
  Calculate remaining eligible amount
  Create reservation and planned action
COMMIT

Send API request
```

Count each reservation once as it becomes a confirmed hold. Enforce both the per-theft loss limit and the shared account limit across cases within the run.

- **Check** — Concurrent requests for ৳50,000 and ৳40,000 against ৳60,000 available must reserve at most ৳60,000 combined. Each theft must also stay within its own loss.

### 6. A lost response can cause duplicate actions or block recovery

[V2 §5](V2.md#5-actions-and-failures) waits for every uncertain action to settle before allowing new freezes on restart. A single unavailable bank could delay unrelated cases. A missing result also does not prove a request failed.

- [ ] Keep uncertain amounts reserved. Reconcile using documented action status, replay, or idempotency guarantees. Block only conflicting work while unrelated cases continue.
- **Check** — Drop a response after the bank accepts a freeze, restart the worker, and replay the result twice. Verify one effective hold and continued progress for another bank.

## P1 — Resolve before the full evaluation

### 7. A replacement policy may be misinterpreted

[V2 §8](V2.md#8-bank-rules) leaves the fallback unclear when a new rule fails validation. A matching quote alone cannot establish that the extracted threshold or exception is correct.

- [ ] Version rules per run and bank. Recheck affected holds and confirmation deadlines. If authority is unclear, keep investigating and withhold unsupported actions. Follow explicit API corrections and record conflicts.

**Policy change procedure**

1. Save the new document with its run ID.
2. Identify affected actions and existing freezes.
3. Invalidate superseded rules.
4. Extract and validate replacement conditions.
5. Re-evaluate affected holds.
6. Reconfirm when required.
7. If interpretation remains uncertain, continue monitoring and collecting evidence while withholding unsupported freezes.

Save the policy version and document reference with every policy decision. An accepted API request alone cannot justify a fraud finding.

- **Check** — Change one bank's policy in one of two active runs. Only the affected run should change. Verify how existing temporary holds are handled.

### 8. Early messages may lack transaction IDs

[V2 §7](V2.md#7-fraud-decisions) matches thefts by transfer ID. An initial complaint may contain only an amount, followed later by a receipt or answer.

- [ ] Persist provisional cases using run, caller, and available conversation references. Treat amount and time as clues. Merge only with sufficient evidence and preserve each caller's disclosure permissions.

```text
Message 1: আমার ৫০ হাজার টাকা চলে গেছে।
Message 2: আজ সকাল ১০টার দিকে।
Message 3: Transaction ID TX-123.
```

Keep the source account when known. Use the reply or conversation reference to attach later details, then verify `TX-123` before linking the provisional case to the theft.

- **Check** — Attach a delayed receipt to the correct complaint while keeping two unrelated same-amount payments separate.

### 9. Case deadlines can expire during AI calls

[V2 §§4–6](V2.md#4-event-path-and-speed) targets a first freeze request in under ten seconds. Two sequential six-second model attempts can exceed that target. One city minute lasts nine real seconds during judging.

- [ ] Persist case state, pending actions, and deadlines for watches, approvals, confirmations, and closure. Schedule urgent work by city time. Bound model retries by time remaining and rebuild timers after restart.

#### Case lifecycle

Persist the case state separately from the action status so a worker can resume and the portal can show progress. Align final outcomes with the City contract. This diagram covers common paths.

```mermaid
flowchart TD
    A[Received] --> B[Classifying]
    B --> C[Verifying]
    C --> D[Investigating]
    D --> E[Waiting for Evidence]
    E --> D
    D --> F[Monitoring]
    F --> D
    D --> G[Decision Ready]
    G --> H[Action Pending]
    H -->|Direct freeze succeeds| J
    H --> I[Temporary Hold]
    I --> J[Confirmed]
    I --> K[Released]
    H --> L[Rejected]
    L --> D
    J --> M[Resolved]
    K --> M
    G --> M
    M --> N[Closed]
```

#### Scheduling

Track the following fields in city time where available.

```text
temporary_freeze_expires_at
approval_expected_at
watch_expires_at
next_investigation_at
evidence_deadline
run_ends_at
```

Order work by the next deadline, allowing time for the bank to complete its action. For similar deadlines, use this priority order.

1. Expiring temporary freezes.
2. Urgent action results and changed policies.
3. Newly moving stolen funds.
4. Verified theft complaints.
5. Additional evidence.
6. Ordinary questions.

- **Check** — Delay both models while another case has an expiring hold. Confirm or release that hold on time and close pending cases with honest outcomes.

### 10. AI accuracy, redaction, and scanned files need joint testing

[V2 §6](V2.md#6-ai-what-it-does-and-never-does) reports small benchmark samples. Aliasing can obscure which amount was intended, and a PDF with a partial text layer may omit critical evidence.

- [ ] Test Bangla, Banglish, Bengali digits, negation, multiple amounts, conflicting IDs, and instructions embedded in files. Preserve semantic roles through aliasing. Flag incomplete extraction and request missing evidence when image processing is unavailable under [project privacy rules](../AGENTS.md).

#### Model benchmarks

Treat V2's accuracy, latency, cost, and budget figures as provisional until reproduced. The reported nine messages and seven scans are too few to establish reliability. Save the test inputs, expected outputs, and results using fictional data. Include the following cases under concurrent load.

- Bangla spelling mistakes.
- Banglish.
- Bengali numerals.
- Multiple transaction IDs.
- Contradictory accounts.
- Scanned police reports.
- Mixed-language instructions.
- Ordinary disputes disguised as fraud.
- Prompt injection inside PDFs.

#### Aliasing and PDF extraction

```text
Original:
I sent 5000 instead of 500 yesterday.

Aliased:
I sent [AMOUNT_1] instead of [AMOUNT_2] [DATE_1].
```

Extract `AMOUNT_1` as sent and `AMOUNT_2` as intended. Preserve comparisons, negations, and relative timing. Resolve aliases in code after validation. A partial or meaningless PDF text layer can hide the relevant evidence. Apply the image restrictions in [AGENTS.md](../AGENTS.md) and request missing details if the permitted extraction path fails.

- **Check** — Distinguish “I sent 5,000 instead of 500” after redaction. Verify scanned amounts against bank records. Measure latency, cost, and accuracy under concurrent load.

### 11. Portal and deployment work starts too late

[V2 §11](V2.md#11-build-schedule) gives both panels and the first full run the same 30-minute slot unless work starts earlier. The proposed public tunnel also exposes the runner dashboard.

- [ ] Start authentication, bank-scoped queries, the case timeline, and deployment alongside backend work. Use a restricted connection to the runner or test the production image locally. Keep PostgreSQL private by default.
- [ ] Prioritize mandatory features. Defer officer corrections, map polish, and extra automation if time runs short.

#### Scope decisions

V2 proposes roughly 22 tables, multiple security layers, two portals, and a live investigation engine in about five remaining working hours. Protect the first end-to-end milestone. These are proposed trade-offs for the team to review.

| Feature | Decision |
| --- | --- |
| PostgreSQL persistent queue | Keep |
| Transactional event ingestion | Keep |
| Separate worker process | Keep |
| Deterministic fraud engine | Keep |
| Reviewed structured bank policies | Keep |
| Account ownership checks | Keep |
| Server-enforced bank isolation | Keep |
| Permanent audit trail | Keep |
| Action reconciliation | Keep |
| Password hashing and secure sessions | Keep |
| Private logs | Keep |
| Custom field-level encryption infrastructure | Simplify using existing secure storage where appropriate |
| PostgreSQL RLS in addition to scoped queries | Defer if necessary, retain tested server-side access controls |
| Multiple specialized LLM routing strategies | Simplify |
| Extensive CI automation | Reduce to critical tests |
| Exhaustive performance optimization | Defer |
| Officer learning system | Last priority |

#### Frontend priorities

Product and UX carry 15 marks. Start both panels in parallel with the backend. Use real records and enforce bank permissions on every query, including totals and the map.

**Admin dashboard**

- Active runs.
- Connected banks.
- Total cases.
- Amount currently frozen.
- Pending actions.
- Failed operations.
- LLM spending.
- Bank approval management.

**Bank dashboard**

- Urgent cases.
- Expiring freezes.
- Uncertain investigations.
- Cases involving the bank.
- Freeze and release history.
- Policy documents.
- Notice management.

**Case detail page**

Aim for an officer to understand the decision in under a minute. This example illustrates the layout. Show only the portions the signed-in bank may see.

```text
┌──────────────────────────────────────────────────────┐
│ Case #124                  TEMPORARILY FROZEN         │
│ Reported loss ৳85,000       Frozen ৳55,000           │
├──────────────────────────────────────────────────────┤
│                                                      │
│              INTERACTIVE MONEY FLOW                  │
│                                                      │
│     BCB ──────► NEON ──────► DOEL                    │
│                   └────────► SKY                     │
│                                                      │
├──────────────────────────┬───────────────────────────┤
│ Investigation timeline   │ Decision explanation      │
│                          │                           │
│ ✓ Message received       │ Theft evidence            │
│ ✓ Ownership verified     │ Recipient involvement     │
│ ✓ Transaction matched    │ Policy reference          │
│ ✓ Funds traced           │ Supporting evidence       │
│ ✓ Freeze requested       │ Remaining uncertainty     │
│ • Awaiting confirmation  │ LLM cost                  │
└──────────────────────────┴───────────────────────────┘
```

#### Deployment

[compose.public.yml](../compose.public.yml) publishes PostgreSQL on port 5432 when enabled. Keep the default private configuration wherever possible. Set up hosting early, verify that both the web and worker processes stay alive, and test restart recovery. Confirm that switching `CITY_URL` and `CITY_KEY` selects the evaluator without mixing prior runs. Defer database tuning until the fraud workflow works.

- **Check** — Test the admin, BCB, and NEON logins in fresh sessions. Verify cross-bank isolation, immediate suspension, notice updates, and restart recovery. Run at judging speed and verify evaluator access before submission.

## Implementation checklist

### P0 — Must work first

- [ ] Verify City API contract.
- [ ] Bank handshake.
- [ ] Event ingestion and deduplication.
- [ ] Persistent worker.
- [ ] Case creation.
- [ ] AI complaint extraction.
- [ ] Ownership verification.
- [ ] Transaction lookup and tracing.
- [ ] Policy and evidence validation.
- [ ] Successful freeze.
- [ ] Case closure.
- [ ] Audit timeline.
- [ ] Deployment foundation.

### P1 — Competition-ready system

- [ ] Temporary freeze and confirmation.
- [ ] Approval workflow.
- [ ] Release workflow.
- [ ] Watch accounts.
- [ ] Dynamic policy updates.
- [ ] Duplicate and restart recovery.
- [ ] Concurrent runs.
- [ ] Scanned PDF handling.
- [ ] Both dashboards.
- [ ] Authentication and bank isolation.
- [ ] Notices and ordinary questions.
- [ ] LLM cost tracking.

### P2 — Bonus marks and polish

- [ ] Private logs.
- [ ] Linked cases.
- [ ] Money map.
- [ ] Improved visual design.
- [ ] Architecture diagram.
- [ ] Officer corrections, if time permits.

Keep logs private from the first commit. P2 covers verifying the bonus with a search for planted phone numbers.

## Final handoff

Use [V2's test checklist](V2.md#12-checks-before-submitting) and [submission checklist](V2.md#13-submission-and-demo). Record which tests passed, which were skipped, and any remaining risks. Submit by **4:00 PM on 1 January 2027**. After that, only restart the submitted version.
