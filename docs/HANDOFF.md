# Implementation handoff

## Where it stands

**Works, with a fake City in tests and on the Test Runner:** reading messages, ownership checks, tracing, signs, freezes under each bank's rule, approval, statements, watches, confirm, extend, release, lost answers, rule changes, closing, replies, sign-in, bank isolation, notices, records and cost.

**How a case moves.** An event saves what it says and wakes its case. One `LOOK` job then settles what is unknown, decides, plans, sends and sets the next look. A look can run at any time and as often as needed, because each action has an `op_key` that is planned once. Looks at one case never overlap.

**Not built yet**

1. Officer corrections, and the money map as a picture. The case page lists the traced payments and linked cases.
2. Row-level security as a second layer behind `portal/queries.js`.
3. `SEND_CODE`. No document asks for it from a caller who is logged in and owns the account.
4. Questions are answered from notices and short documents by matching words, so a Banglish question may miss an English document.

**Before a release:** apply migrations `0001` to `0004` with the owner role, set the worker and admin settings in [the deployment notes](../ops/deploy/README.md), and change `CITY_INSTANCE` whenever the City server changes.

**When you add a job kind,** put its handler in `work/handlers.js`. It must be safe to run twice. The worker renews the lease while a job runs. Never retry a transaction that does network work.

## Code map

| File | Responsibility |
|---|---|
| `server/src/web.js` | Validate configuration, own the pool and HTTP lifecycle, drain on SIGTERM or SIGINT |
| `server/src/app.js` | Construct Express without listening. Register middleware, health probes, future routes, static bundle and final errors in order |
| `server/src/http/` | Request lifecycle, server-generated IDs and stable error shapes |
| `server/src/config.js` | Explicit settings only. Keep provider and migration credentials out of web configuration |
| `server/src/log.js` | Closed Zod schemas and newline-delimited JSON to standard output |
| `server/src/db/` | Drizzle schema and migrations, TLS pool, readiness query and single-client transaction helper |
| `server/src/worker.js` | Own the job loop, `LISTEN` connection and replay timer |
| `server/src/city/` | City client, rate limit, event shapes and removal of codes and phones |
| `server/src/events/` | Ingress, event store, queue, run handlers, replay and worker loop |
| `server/src/cases/` | Pure decisions: `ledger.js` traces, `signs.js` finds facts, `decide.js` holds the table, `policy.js` every threshold, `words.js` what callers read |
| `server/src/rules/` | `library.js` the checked bank rules, `rule.js` which one applies and what proof it needs |
| `server/src/ai/` | `alias.js` hides private values, `read.js` reads text, `rules.js` reads a changed rule, `local.js` works without a model |
| `server/src/work/` | `look.js` one look at a case, `identify.js` who and which payment, `picture.js` the trace, `theft.js` and `release.js` what to do, `actions.js` send once and settle |
| `server/src/portal/` | Sign-in, routes and bank-scoped queries |
| `server/src/crypto.js` | Payload encryption, fingerprints and secret comparison |
| `server/test/` | Unit tests, and whole cases against the fake City in `helpers/city.js` |
| `web/src/` | `api.js` talks to the server, `parts.jsx` shared pieces, `pages/` one file for each group of pages, `style.css` the whole look |

Each reserved domain folder has a short boundary description. Keep route parsing, orchestration, pure decisions and storage separate. Inject external dependencies so tests can use local fakes. Avoid global clients and shared mutable state.

## Extension rules

- Route labels are developer-defined constants. Extend the closed route list in `log.js` and set `res.locals.route` in the handler. Do not use actual paths, parameters, query strings, IPs, inbound request IDs, user IDs, raw errors or bodies as labels. The logger discards invalid records. Add a privacy regression test whenever a field changes.
- API errors return an HTTP status with `error.code` and a server-generated `error.requestId` matching the `X-Request-Id` response header. Map expected errors to fixed codes. Add body parsing only where needed with size, type and schema checks. Keep proxy access logs equally restrictive.
- The access log records outcomes and duration. Keep business decisions in the future transactional audit journal. Never infer that an operation succeeded from the HTTP log alone.
- Use `inTransaction(pool, async tx => …)` for atomic SQL work. Use `tx` for every statement, parameterize values and keep the callback free of network calls. Handle an uncertain commit through reconciliation and idempotency.
- Before adding any model traffic, satisfy the user's alias-only requirement for every input including scans. A page-image toggle or vendor retention setting cannot authorize sending private data. Keep original pages and identifying text local. Reject unrecognized aliases and restore approved fields only on the server for an authorized recipient.
- Keep this scaffold private to the team. Share repository source and the lockfile. Exclude local environments, private keys, logs, database exports, `node_modules` and generated bundles.
