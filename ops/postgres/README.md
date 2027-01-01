# Golden Hour Postgres

Runs on the shared server in `/opt/golden-hour`. Secrets live only in that folder's `.env` and in each developer's own `.env`.

## Connect

Get the two URLs privately from a teammate, put them in your `.env`, and run from the repo root (the certificate path is relative):

- `DATABASE_URL` (`golden_app`): the running app. Reads and writes rows, cannot change tables.
- `MIGRATION_DATABASE_URL` (`golden_owner`): migrations only.

```bash
set -a; . ./.env; set +a
psql "$DATABASE_URL"
```

For a GUI, set SSL mode to `verify-full` (or `verify-ca`) and choose `ops/postgres/ca.crt` as the root certificate.

## Close public access

On the server, set `COMPOSE_FILE=compose.yml` in `/opt/golden-hour/.env`, then run:

```bash
docker compose up -d --wait
```

Data is kept. Only containers on the internal `db` network can then connect, at host `postgres`. Attach only the main app to it. Change both role passwords at the same time, since the team has them.

## Backups

Hourly to `/var/backups/golden-hour` on the same server, newest 48 kept. They do not survive loss of the server.

```bash
docker exec -i -u postgres golden-hour-postgres pg_restore --clean --if-exists -d golden_hour < FILE.dump
```
