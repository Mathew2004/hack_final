# Golden Hour

The Golden Hour service for the Byte City team. Read [AGENTS.md](AGENTS.md), the [mission](PROBLEM_RAW.md) and [V3 plan](plan/V3.md) before implementing features.

**This build handles a case from the message to the closing report.** It reads a message, checks the payment in the bank records, follows the money, judges each account, asks for a lawful freeze or a release, and closes the case with its reasons. The portal has an admin panel and a bank view. Its look is basic on purpose: change `web/src/style.css` and `web/src/parts.jsx`.

## Run locally

Use Node 24 and run from the repository root.

```sh
npm ci
npm run check
npm start
```

Open [localhost:3000](http://127.0.0.1:3000). The check runs JavaScript type checking, Node tests and the Vite build. It requires no database or API key, and skips the database tests without one. For hot reload, run `npm run dev` and `npm run dev:web` in separate terminals and open [localhost:5173](http://127.0.0.1:5173). Vite forwards API, health and event paths to port 3000. Rebuild after frontend edits when serving the bundle from Express.

| Endpoint | Current behavior |
|---|---|
| `GET /health/live` | 200 if the HTTP process responds |
| `GET /health/ready` | 200 after a successful database probe, otherwise 503. Only checks infrastructure. |
| `POST /events` | 200 once the event and its job are saved. 401 for a wrong key, 400 for a bad event, 503 if it cannot be stored |
| `/api/*` | The portal. Every route checks role, bank and approval. See `server/src/portal/routes.js` |
| `/api/reports`, `/api/client/signup` | The customer portal at `/#/client`. A client opens a case and the worker answers it. It never reaches the City, so it cannot freeze money ([V3 §9](plan/V3.md)) |
| `GET /` | Built React shell when `web/dist` exists |
| Other paths | JSON 404, no implicit SPA fallback |

### Against the Test Runner

Use a throwaway database on your own computer, never the shared one.

```sh
docker run -d --name gh-dev-pg -e POSTGRES_PASSWORD=dev -p 127.0.0.1:55432:5432 postgres:18.7-trixie
docker exec gh-dev-pg createdb -U postgres golden_dev
```

Put these in `.env.dev`, which Git ignores: `DATABASE_URL` and `MIGRATION_DATABASE_URL` as `postgresql://postgres:dev@127.0.0.1:55432/golden_dev`, the four City settings, `HOST=0.0.0.0`, `PORT=3000`, `ADMIN_EMAIL` and `ADMIN_PASSWORD`. Then run `node --env-file=.env.dev server/src/migrate.js`, `npm run dev:local` and `npm run worker:local`. In the runner's dashboard, set the event URL to `http://host.docker.internal:3000/events`.

## Configuration

The server reads the root `.env` in development. Exported variables take precedence. Start with [.env.example](.env.example) on a new checkout and leave `DATABASE_URL` unset until you have a working connection. Never copy the root environment into `web/`. The example includes separate infrastructure variables which the app does not use.

- `HOST` defaults to `127.0.0.1` and `PORT` to `3000`. Bind `0.0.0.0` only on an appropriate network.
- `DATABASE_URL` uses the app role and the [project CA](ops/postgres/README.md). Preserve `sslmode=verify-full&sslrootcert=ops/postgres/ca.crt`. Use URL-encoded credentials. Keep the owner and migration secrets out of runtime deployments.
- `CITY_URL`, `CITY_KEY`, `CITY_INSTANCE` and `DATA_KEY` go together. Without them `/events` answers 503 and the worker does not start. Losing `DATA_KEY` makes stored events unreadable.
- `npm run db:migrate` applies `server/migrations` with `MIGRATION_DATABASE_URL`. Run it before starting a new version. After editing `server/src/db/schema.js`, run `npm run db:generate` and review the SQL.
- `npm run worker` starts the job worker. Run exactly one. `npm run worker:check` only probes the database.
- `TEST_DATABASE_URL` turns on the database tests. Use a disposable server and a role that can create databases. Each test makes its own database and drops it.
- With `NODE_ENV=production`, inject configuration at runtime. Startup requires a database URL and built web assets. Use a TLS reverse proxy, budget at least ten seconds for graceful shutdown, and supervise the process. Database connectivity is checked at readiness time.

## Extend

Start with the [implementation handoff](docs/HANDOFF.md). Use `npm test` for the synthetic, local-only tests and `npm run typecheck` for strict JSDoc checks. Run `npm run check` and `npm audit` before handing off changes. The automated suite uses a fake City and no model. Set `TEST_DATABASE_URL` for the case, recovery and portal tests. Two scripts measure the models on real calls: `server/eval/run.js` for reading messages and `server/eval/rules.js` for reading bank rules.
