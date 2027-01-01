#!/bin/bash
set -euo pipefail
umask 077
state=/var/lib/golden-hour
config=/etc/golden-hour
cd "$state/repo.git"
exec 9>"$state/lock"
flock -n 9 || exit 0
# Stop five minutes before 16:00 Asia/Dhaka. Recheck immediately before switching.
allowed() {
  [[ ! -e $state/freeze && $(date -u +%Y%m%d%H%M) < 202701010955 ]]
}
allowed || exit 0
export GIT_SSH_COMMAND='ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=8'
if [[ ${1:-} == --initial ]]; then
  [[ ! -e $state/deployed ]]
  target=$(git rev-parse --verify "$2^{commit}")
else
  ref=$(git ls-remote origin refs/heads/release)
  [[ -n $ref ]] || exit 0
  target=${ref%%[[:space:]]*}
  [[ $target =~ ^[a-f0-9]{40}$ ]]
  if [[ ${1:-} != --retry ]]; then
    for record in deployed failed; do
      if [[ -e $state/$record && $(cat "$state/$record") == "$target" ]]; then exit 0; fi
    done
  fi
  git fetch -q --depth=1 origin "$target"
fi
export REVISION=$target
old=$(sed -nE 's/^proxy_pass http:\/\/127\.0\.0\.1:(310[01]);$/\1/p' "$state/upstream.conf")
[[ $old == 3100 || $old == 3101 ]]
export SLOT=$((6201-old))
compose() {
  docker compose -p "golden-web-$SLOT" -f "$config/compose.yml" "$@"
}
route() {
  echo "proxy_pass http://127.0.0.1:$1;" > "$state/upstream.new" &&
    mv "$state/upstream.new" "$state/upstream.conf" &&
    nginx -t -q && systemctl reload nginx
}
switched=no
started=no
cleanup() {
  result=$?
  if ((result != 0)); then
    echo "$target" > "$state/failed"
    echo "release failed $target"
    if [[ $switched == yes ]]; then
      route "$old" || { echo "NGINX ROLLBACK FAILED"; exit 1; }
    fi
    if [[ $started == yes ]]; then compose down; fi
    exit "$result"
  fi
}
trap cleanup EXIT
echo "checking $target"
timeout 360 bash "$config/build.sh" "$target" > "$state/build.log" 2>&1
allowed || exit 1
started=yes
compose run --rm --no-deps -T web timeout 20 node server/src/worker.js --check >/dev/null 2>&1
compose up -d --wait --wait-timeout 45 web
curl -fsS --max-time 3 "http://127.0.0.1:$SLOT/" >/dev/null
if [[ ${1:-} != --initial ]]; then
  [[ $(git ls-remote origin refs/heads/release) == "$ref" ]] || exit 1
fi
allowed || exit 1
switched=yes
route "$SLOT"
sleep 1
curl -fsS --max-time 4 --resolve byte-city.shirshen.me:443:127.0.0.1 \
  https://byte-city.shirshen.me/health/ready | grep -q '"ready"'
# One worker, on the same version. Jobs keep their place while it is replaced.
if [[ -e $config/worker.compose.yml ]]; then
  docker compose -f "$config/worker.compose.yml" up -d --no-deps worker
fi
echo "$target" > "$state/deployed.new"
mv "$state/deployed.new" "$state/deployed"
trap - EXIT
echo "live $target port $SLOT"
: > "$state/failed"
sleep 15
SLOT=$old
compose down
