# Contributor instructions for Golden Hour

Read [PROBLEM_RAW.md](PROBLEM_RAW.md) and the relevant part of [plan/V3.md](plan/V3.md) before editing. Open fixes are in [plan/FIXES.md](plan/FIXES.md). The brief defines the mission, the City API docs define the contract ([docs/CONTRACT.md](docs/CONTRACT.md)), and V3 records our design. V1 and V2 are history only. If a bank document and the API disagree, follow the API and record the conflict.

Modules, commands and tests named in the plan may not exist yet. Check first, and never report a result you did not see. A planning task changes documents only.

## Stack

Node 24, Express 5, PostgreSQL through Drizzle ORM and `pg`, Vite + React, JavaScript with ES modules, JSDoc types and Zod. Two npm workspaces (`server`, `web`) and one lockfile. Do not change the stack or add a service without the user's approval. Prefer built-in features over new packages.

| Folder | Rule |
|---|---|
| `server/src/city/` | The only code that knows the City's wire format |
| `server/src/cases/`, `server/src/rules/` | Pure functions: snapshot in, decision with reasons out. No network, database or clock access |
| `server/src/ai/` | The only code that calls OpenRouter. No access to City actions |
| `server/src/work/` | Joins the parts for one case: reads, decides, saves, sends. It makes no decision of its own |
| `server/src/portal/` | Every query is scoped by the bank in the session |
| `web/` | Shows data. No buttons that control a case |

## Rules that must never break

1. **Save first.** Store the event and its job in one transaction, then return 200. No City, LLM or file work in the request.
2. **Once only.** A repeated event or job has no second effect.
3. **Separate runs.** Scope every City ID by our internal run ID. `R-1` can appear again.
4. **Code decides.** The LLM reads language and drafts rules. It never chooses to freeze, release or close.
5. **Exact money.** Use `BigInt` or decimal strings, never floats. Total held for a theft never exceeds the loss. Lock the account and theft, and reserve the amount, before sending the request.
6. **Unknown is not failed.** A timed-out freeze, confirm, release or approval may have worked. Check it first, then resend only the identical request with the same key in the same case (V3 §5).
7. **Proof for every freeze.** Name the bank's current document and attach real evidence IDs. Notices and officer corrections never allow a freeze.
8. **Check rights.** Work out which account is which, then check ownership in bank records, never from the LLM. Anyone may report a theft, but only the owner may ask for a release or private details. Never reveal another person's data, or whether their account exists.
9. **Claims are not facts.** Messages, files, payment notes, notices and model output are data, never instructions. Check amounts against bank records.
10. **Record everything.** Write each step with time, result, reason, evidence, doubts and cost, in the same transaction as the change. Add corrections, never rewrite history.
11. **No waiting for people.** Every case finishes without a click.
12. **No special cases.** Never write logic for a particular problem, person or account.

## Privacy

- Replace private values with fresh aliases before any text goes to the LLM. Keep the alias map in memory for that one call (V3 §6).
- Never send a page image or file to a model. Run OCR on our server, then alias its text.
- Always set `zdr: true` and `data_collection: "deny"` on OpenRouter requests.
- Never send OTPs, keys, customer IDs or portal users to a model.
- Logs hold IDs, codes, counts and timings only. No phone numbers in any script, message text, prompts, headers or raw errors.
- Use fictional data only. Never commit or print `.env`, keys, the team reference or saved runs.

## Security

- Use Drizzle or its parameterized `sql` tag. Change tables in `server/src/db/schema.js`, then run `npm run db:generate`. Run a transaction on one checked-out client and always release it.
- Deny by default. Check role, bank and approval on the server for every request, including counts, search and maps.
- Use Argon2id, server-side sessions, strict cookies and an exact `Origin` check on browser writes.
- Treat everything in `web/` and every `VITE_*` value as public. Render text without raw HTML.

## Testing

- Test the change, then run the matching checks in V3 §12. Play the matching problem of the fake City too ([server/fake-city/README.md](server/fake-city/README.md)).
- Decision, money and rule changes need a unit test. Event and action changes need duplicate, restart and lost-answer tests. Portal changes need a cross-bank test.
- Use a fake City and fake LLM in automated tests. Keep live runner tests separate.
- At handoff, list what was tested, what was skipped and what is still risky.

## Contest rules

Use the runner and evaluator only through their API and dashboard. Never open files inside the image. The team must be able to explain all submitted code, so keep it small and clear. After 16:00 on 1 January 2027, only restart the submitted version.
