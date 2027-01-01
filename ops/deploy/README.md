# Golden Hour releases

The VPS polls the private repository every 30 seconds. A push to `main` only runs CI.
To publish a reviewed commit before the freeze, use `git push origin HEAD:release`.
This creates the branch on first use. Never force-push. Restrict release writes to
trusted maintainers in GitHub. Anyone who controls that branch can run application
code with live database access. GitHub Actions needs no VPS credentials.

CI and the VPS both run `bash ops/deploy/build.sh HEAD` against committed files.
The VPS uses a separately installed, root-owned copy of the scripts and Dockerfile.
It independently checks the lockfile install, typecheck, tests, web build and
high-severity production npm audit. It does not wait for Actions. Keep the Git
archive file list and runtime COPY instructions current when adding app files.
Builds have no production environment. The final image runs as UID 1000.

## Operations on the VPS

Run these commands as root. PostgreSQL lives in its own Compose project.
Never run `compose down` from the database directory as part of an app release.

```sh
systemctl list-timers golden-hour-deploy.timer
journalctl -u golden-hour-deploy.service -n 30
cd /var/lib/golden-hour
cat deployed upstream.conf
curl -fsS https://byte-city.shirshen.me/health/ready
```

A failed revision is skipped until the next commit or a manual retry with
`bash /etc/golden-hour/deploy.sh --retry`. Inspect the private build.log on the
host. Keep its contents out of chat. Failed readiness leaves the old slot live.
A failed HTTPS check after the switch restores the old nginx upstream. For a
later regression before submission, revert the change in Git and push the
reviewed revert to release. No automated database migrations or down migrations
run. Use backwards-compatible schema changes. Monitor disk space for images
and build cache on this shared host.

### Manually pause deployments

There is no automatic cutoff. To pause releases and wait for any current deployment to finish, run

```sh
touch /var/lib/golden-hour/freeze
systemctl disable --now golden-hour-deploy.timer
flock /var/lib/golden-hour/lock cat /var/lib/golden-hour/deployed
```

Verify the printed commit against the submission. After 16:00 only restart
the existing container. These commands preserve its image and environment.

```sh
slot=$(sed -nE 's/^proxy_pass http:\/\/127\.0\.0\.1:(310[01]);$/\1/p' /var/lib/golden-hour/upstream.conf)
name="golden-web-${slot:?}-web-1"
docker stop -t 15 "$name"
docker start "$name"
curl --retry 5 --retry-connrefused --retry-delay 1 -fsS https://byte-city.shirshen.me/health/ready
```

## Host layout and secrets

- Root owns /etc/golden-hour and /var/lib/golden-hour, both mode 0700.
  Install reviewed deployment files in the first directory, the service and
  timer in /etc/systemd/system, and nginx.conf in /etc/nginx/sites-available/byte-city.
  The previous site configuration is saved as /var/lib/golden-hour/nginx.original.
- The second directory contains repo.git (bare, SSH origin with verified host
  key), the active upstream.conf and deployment state. For a new installation
  initialize upstream.conf to `proxy_pass http://127.0.0.1:3101;`, fetch the
  approved SHA into repo.git and run `bash /etc/golden-hour/deploy.sh --initial SHA`
  before enabling the timer. nginx and the existing certificate must be present.
- The ignored local .env.production uses the Docker DNS name postgres with
  verify-full. Set NODE_ENV, HOST, PORT, PUBLIC_ORIGIN, DATABASE_URL, CITY_URL,
  CITY_KEY, CITY_INSTANCE and DATA_KEY
  in /etc/golden-hour/web.env (0600, raw Docker values). Never source the file
  as shell code. Keep OpenRouter local until the worker needs it. A changed
  environment requires a new deployment before the freeze.
- The worker is its own Compose project. Install worker.compose.yml and the
  updated deploy.sh in /etc/golden-hour, and create /etc/golden-hour/worker.env
  (0600, raw Docker values) with NODE_ENV, DATABASE_URL, CITY_URL, CITY_KEY,
  CITY_INSTANCE, DATA_KEY and OPENROUTER_API_KEY. CITY_* and DATA_KEY must be the
  same as in web.env. A release then replaces the worker after the web switch.
  Run exactly one. Verify that events are processed before submission.
- Apply migrations with the owner role before each release that needs them.
  0001 to 0004 are needed before the first release with case handling.
- Add ADMIN_EMAIL and ADMIN_PASSWORD (12 characters or more) to web.env. The web
  process creates that admin when it starts.
- Before the first run, follow ../postgres/README.md to close public access and
  rotate credentials. Update both app environment files and redeploy. Keep
  the database network name golden-hour_db. Retest readiness after rotation.
