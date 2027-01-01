# The fake City needs PostgreSQL's own programs, which Windows does not have.
# Use docker.js to build and run it. See README.md.
FROM node:24-bookworm-slim AS node

FROM postgres:18.7-trixie
COPY --from=node /usr/local/bin/node /usr/local/bin/
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm && mkdir /app && chown postgres /app
WORKDIR /app
USER postgres
ENV HOME=/tmp
# The packages for Linux. The code itself is mounted when it runs, so a change needs no new image.
COPY --chown=postgres package.json package-lock.json ./
COPY --chown=postgres server/package.json server/
COPY --chown=postgres web/package.json web/
RUN npm ci --ignore-scripts --no-fund --no-audit
ENTRYPOINT ["bash", "-c", "cp -r /code/server /app/ && exec node server/fake-city/run.js \"$@\"", "fake-city"]
