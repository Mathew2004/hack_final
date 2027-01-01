# Golden Hour

Runnable starter for the Byte City team. Read [AGENTS.md](AGENTS.md), the [mission](PROBLEM_RAW.md) and [V2 plan](plan/V2.md) before implementing features.

**This build cannot accept events.** There is no City client, persistent queue, case logic, model integration, authentication or portal data. The frontend is a placeholder. Do not register this build with the evaluator.

## Run locally

Use Node 24 and run from the repository root.

```sh
npm ci
npm run check
npm start
```

Open [localhost:3000](http://127.0.0.1:3000). The check runs JavaScript type checking, Node tests and the Vite build. It requires no database or API key. For hot reload, run `npm run dev` and `npm run dev:web` in separate terminals and open [localhost:5173](http://127.0.0.1:5173). Vite forwards API, health and event paths to port 3000. Rebuild after frontend edits when serving the bundle from Express.

| Endpoint | Current behavior |
|---|---|
| `GET /health/live` | 200 if the HTTP process responds |
| `GET /health/ready` | 200 after a successful database probe, otherwise 503. Only checks infrastructure. |
| `POST /events` | 503 with `INGRESS_DISABLED`. Never acknowledges data it cannot store. |
| `GET /` | Built React shell when `web/dist` exists |
| Other paths | JSON 404, no implicit SPA fallback |

## Configuration

The server reads the root `.env` in development. Exported variables take precedence. Start with [.env.example](.env.example) on a new checkout and leave `DATABASE_URL` unset until you have a working connection. No model or City key is needed. Never copy the root environment into `web/`. The example includes separate infrastructure variables which the app does not use.

- `HOST` defaults to `127.0.0.1` and `PORT` to `3000`. Bind `0.0.0.0` only on an appropriate network.
- `DATABASE_URL` uses the app role and the [project CA](ops/postgres/README.md). Preserve `sslmode=verify-full&sslrootcert=ops/postgres/ca.crt`. Use URL-encoded credentials. Keep the owner and migration secrets out of runtime deployments.
- `npm run worker:check` runs a read-only PostgreSQL probe and exits. It deliberately does not start a worker loop.
- With `NODE_ENV=production`, inject configuration at runtime. Startup requires a database URL and built web assets. Use a TLS reverse proxy, budget at least ten seconds for graceful shutdown, and supervise the process. Database connectivity is checked at readiness time.

## Extend

Start with the [implementation handoff](docs/HANDOFF.md). Use `npm test` for the synthetic, local-only tests and `npm run typecheck` for strict JSDoc checks. Run `npm run check` and `npm audit` before handing off changes. The automated suite exercises scaffolding only. The mission checks in V2 §12 remain open.
