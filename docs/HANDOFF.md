# Implementation handoff

## Where to start

1. Verify the runner contract against its public docs using [V3 §2](../plan/V3.md#2-what-the-city-api-allows). Record the answers in `docs/CONTRACT.md`. Keep real payloads, secrets and team details out of the repository.
2. **Started.** Runs, bank connections, events, jobs and a minimal `actions` table exist. Apply migration `0001` before releasing this code, because ingress reads the new `generation` column. Add further migrations using the existing [PostgreSQL roles](../ops/postgres/README.md). Keep schema changes separate from server startup. Test against a disposable database.
3. **Done with a fake City.** Ingress, queue, replay and bank connection work. Next, register with the runner and repeat on `test-1`.
4. Add a handler in `events/handlers.js` for each remaining event kind. Until then its jobs wait as `READY`. Every handler must be safe to run twice. A job lease lasts 15 s and is not extended, so add renewal before any handler can take longer, such as one that calls a model.
   Save every action in `actions` with its City ID. Ingress reads `request.info` there and removes only answers to `ONE_TIME_CODE`. For an unknown action it still removes a bare 4 to 8 digit answer, which may be an amount, so the handler must read that answer again from the City. Never automatically retry a transaction that performs network I/O.
5. Add features against the [V3 schedule and checks](../plan/V3.md#12-checks-before-submitting). Each feature needs its own real tests. Keep integration tests disconnected from live City and model endpoints by default.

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
| `server/src/events/` | Ingress, event store, queue, handlers, replay and worker loop |
| `server/src/crypto.js` | Payload encryption, fingerprints and secret comparison |
| `server/test/` | Synthetic HTTP, privacy, configuration and transaction tests |
| `web/src/` | Public React entry point. Replace the placeholder with authorized views |

Each reserved domain folder has a short boundary description. Keep route parsing, orchestration, pure decisions and storage separate. Inject external dependencies so tests can use local fakes. Avoid global clients and shared mutable state.

## Extension rules

- Route labels are developer-defined constants. Extend the closed route list in `log.js` and set `res.locals.route` in the handler. Do not use actual paths, parameters, query strings, IPs, inbound request IDs, user IDs, raw errors or bodies as labels. The logger discards invalid records. Add a privacy regression test whenever a field changes.
- API errors return an HTTP status with `error.code` and a server-generated `error.requestId` matching the `X-Request-Id` response header. Map expected errors to fixed codes. Add body parsing only where needed with size, type and schema checks. Keep proxy access logs equally restrictive.
- The access log records outcomes and duration. Keep business decisions in the future transactional audit journal. Never infer that an operation succeeded from the HTTP log alone.
- Use `inTransaction(pool, async tx => …)` for atomic SQL work. Use `tx` for every statement, parameterize values and keep the callback free of network calls. Handle an uncertain commit through reconciliation and idempotency.
- Before adding any model traffic, satisfy the user's alias-only requirement for every input including scans. A page-image toggle or vendor retention setting cannot authorize sending private data. Keep original pages and identifying text local. Reject unrecognized aliases and restore approved fields only on the server for an authorized recipient.
- Keep this scaffold private to the team. Share repository source and the lockfile. Exclude local environments, private keys, logs, database exports, `node_modules` and generated bundles.
