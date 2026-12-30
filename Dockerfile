FROM oven/bun:1.3.14@sha256:e10577f0db68676a7024391c6e5cb4b879ebd17188ab750cf10024a6d700e5c4 AS bun

# Bun manages packages and scripts. The server and its tools run on Node.
FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS base
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
COPY package.json bun.lock ./
RUN chmod a+r package.json bun.lock

FROM base AS production-deps
RUN bun install --production --frozen-lockfile --network-concurrency=12

FROM production-deps AS build
RUN bun install --frozen-lockfile --network-concurrency=12
COPY tsconfig.json vite.config.ts index.html LICENSE ./
COPY src/ ./src/
COPY public/ ./public/
COPY scripts/ ./scripts/
# A source archive may have been extracted under umask 077. Normalize the
# packaged inputs only. Don't copy source maps or raw web sources to runtime.
RUN chmod -R a+rX src scripts public tsconfig.json LICENSE && \
    bun run build && test -z "$(find dist -name '*.map' -print -quit)"

# Trace runtime imports without changing Node/tsx execution. A stray .ts file
# in the build context must not end up in a distributable image.
RUN bun - <<'JS'
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
async function stage(target, entrypoints) {
  const result = await Bun.build({ entrypoints, target: 'node', packages: 'external', metafile: true })
  if (!result.success) throw Error('Failed to trace ' + target)
  for (const path of Object.keys(result.metafile.inputs)) {
    if (!/^(src|scripts)\/[\w/-]+\.ts$/.test(path)) throw Error('Unexpected runtime input ' + path)
    mkdirSync(target + '/' + dirname(path), {recursive: true})
    copyFileSync(path, target + '/' + path)
  }
}
await stage('postgres', ['src/server/index.ts', 'scripts/recover.ts'])
await stage('adapter', ['scripts/convex-selfhost-web.ts'])
JS

FROM base AS postgres
ENV NODE_ENV=production PORT=3000
COPY --from=production-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/postgres/ ./
COPY --from=build /app/scripts/start-render.sh ./scripts/
COPY --from=build /app/tsconfig.json /app/LICENSE ./
ARG BRAIN_REVISION=local
LABEL org.opencontainers.image.revision=$BRAIN_REVISION
USER node
EXPOSE 3000
CMD ["bun", "run", "start"]

# The separate Convex Compose file uses the default target for web and admin.
FROM postgres AS runtime
COPY --from=build /app/adapter/ ./
