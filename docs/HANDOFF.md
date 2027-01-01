# Implementation handoff

## Where to start

1. Verify the runner contract against its public docs using [V2 §2](../plan/V2.md#2-contract-gate-do-this-first). Record the answers in `docs/CONTRACT.md`. Keep real payloads, secrets and team details out of the repository.
2. Add reviewed migrations using the existing [PostgreSQL roles](../ops/postgres/README.md). Keep schema changes separate from server startup. Test against a disposable database.
3. Build the first vertical slice from authenticated ingress through a durable job. Replace the disabled handler only when a committed event and job are guaranteed before HTTP 200. Test concurrent duplicates, restart, unavailable storage and replay before registration.
4. Replace the worker preflight with a supervised worker when the queue exists. Reuse the pool and logger. Handle signal-driven draining, loss of leases and ambiguous external outcomes. Never automatically retry a transaction that performs network I/O.
5. Add features against the [V2 schedule and checks](../plan/V2.md#12-checks-before-submitting). Each feature needs its own real tests. Keep integration tests disconnected from live City and model endpoints by default.

## Code map

| File | Responsibility |
|---|---|
| `server/src/web.js` | Validate configuration, own the pool and HTTP lifecycle, drain on SIGTERM or SIGINT |
| `server/src/app.js` | Construct Express without listening. Register middleware, health probes, future routes, static bundle and final errors in order |
| `server/src/http/` | Request lifecycle, server-generated IDs and stable error shapes |
| `server/src/config.js` | Explicit settings only. Keep provider and migration credentials out of web configuration |
| `server/src/log.js` | Closed Zod schemas and newline-delimited JSON to standard output |
| `server/src/db/` | TLS pool, readiness query and single-client transaction helper |
| `server/src/worker.js` | One-shot database preflight until job processing is implemented |
| `server/test/` | Synthetic HTTP, privacy, configuration and transaction tests |
| `web/src/` | Public React entry point. Replace the placeholder with authorized views |

Each reserved domain folder has a short boundary description. Keep route parsing, orchestration, pure decisions and storage separate. Inject external dependencies so tests can use local fakes. Avoid global clients and shared mutable state.

## Extension rules

- Route labels are developer-defined constants. Extend the closed route list in `log.js` and set `res.locals.route` in the handler. Do not use actual paths, parameters, query strings, IPs, inbound request IDs, user IDs, raw errors or bodies as labels. The logger discards invalid records. Add a privacy regression test whenever a field changes.
- API errors return an HTTP status with `error.code` and a server-generated `error.requestId` matching the `X-Request-Id` response header. Map expected errors to fixed codes. Add body parsing only where needed with size, type and schema checks. Keep proxy access logs equally restrictive.
- The access log records outcomes and duration. Keep business decisions in the future transactional audit journal. Never infer that an operation succeeded from the HTTP log alone.
- Use `transaction(pool, async client => …)` for atomic SQL work. Use that client for every statement, parameterize values and keep the callback free of network calls. Handle an uncertain commit through reconciliation and idempotency.
- Before adding any model traffic, satisfy the user's alias-only requirement for every input including scans. A page-image toggle or vendor retention setting cannot authorize sending private data. Keep original pages and identifying text local. Reject unrecognized aliases and restore approved fields only on the server for an authorized recipient.
- Keep this scaffold private to the team. Share repository source and the lockfile. Exclude local environments, private keys, logs, database exports, `node_modules` and generated bundles.
