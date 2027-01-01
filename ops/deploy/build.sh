#!/bin/bash
set -euo pipefail
# Run against a Git repository. Only tracked application inputs enter BuildKit.
here=$(cd "$(dirname "$0")" && pwd)
sha=$(git rev-parse --verify "${1:-HEAD}^{commit}")
context=$(mktemp -d)
trap 'rm -r "$context"' EXIT
git archive --format=tar "$sha" -- package.json package-lock.json jsconfig.json \
  drizzle.config.js server/migrations server/package.json server/src server/test web/package.json web/index.html \
  web/src web/vite.config.js ops/postgres/ca.crt > "$context/source.tar"
cp "$here/Dockerfile" "$context/"
docker build --label "org.opencontainers.image.revision=$sha" -t "golden-hour:$sha" "$context"
docker run --rm --cap-drop ALL --security-opt no-new-privileges --memory 512m \
  "golden-hour:$sha" npm audit --omit=dev --audit-level=high
