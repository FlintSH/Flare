# Node.js 25 and later no longer bundle Corepack, which installs pnpm below.
# Stay on Node.js 24 LTS, the version CI uses, rather than the moving node:lts.
# The slim image has no compilers: every native dependency ships a prebuilt
# binary for linux/amd64 and linux/arm64.
FROM node:24-bookworm-slim AS base
WORKDIR /app

# Corepack provisions the exact pnpm version pinned in package.json's
# "packageManager" field, into a cache every user can read. HUSKY=0 stops the
# prepare script from trying to install git hooks, since .git isn't part of
# the build context.
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
ENV COREPACK_HOME=/usr/local/corepack
ENV HUSKY=0
ENV NEXT_TELEMETRY_DISABLED=1

# Prisma picks its engine by the OpenSSL it finds, when installing and when
# running. The certificates are for TLS to a database, to S3 and from curl.
RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates openssl && \
    rm -rf /var/lib/apt/lists/* && \
    corepack enable pnpm

FROM base AS deps

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY prisma ./prisma

# The postinstall script generates the Prisma client from prisma/. Installing
# also downloads pnpm, which the runtime image keeps for PR preview builds
# (Dockerfile.preview) and ad-hoc container commands like `pnpm prisma`.
RUN pnpm install --frozen-lockfile && chmod -R a+rX /usr/local/corepack

FROM deps AS builder

COPY . .

ENV NODE_ENV=production

# Flare's CI checks types in a job of its own and sets this to 1, so its image
# builds don't check them a second time. Leave it unset anywhere else.
ARG FLARE_SKIP_BUILD_TYPECHECK=
# Build the standalone server output, drop the build cache, overlay the small
# set of runtime packages used by startup/model child scripts (which Next.js
# output tracing does not see), and prune unused binaries, WASM engines, and
# duplicate Prisma query engines.
RUN FLARE_SKIP_BUILD_TYPECHECK=$FLARE_SKIP_BUILD_TYPECHECK pnpm build && \
    rm -rf .next/cache && \
    node -e ' \
      const fs = require("node:fs"); \
      const path = require("node:path"); \
      const { createRequire } = require("node:module"); \
      const srcNm = "/app/node_modules"; \
      const srcPnpm = path.join(srcNm, ".pnpm"); \
      const dstRoot = "/app/.next/standalone"; \
      const dstNm = path.join(dstRoot, "node_modules"); \
      const dstPnpm = path.join(dstNm, ".pnpm"); \
      const extraRoots = ["bcryptjs", "@huggingface/tokenizers", "onnxruntime-node", "prisma"]; \
      const visited = new Set(); \
      const entries = new Set(); \
      function walk(pkgPath) { \
        if (!fs.existsSync(pkgPath)) return; \
        const real = fs.realpathSync(pkgPath); \
        if (visited.has(real)) return; \
        visited.add(real); \
        const rel = path.relative(srcPnpm, real); \
        const entry = rel.split(path.sep)[0]; \
        if (entry && !entry.startsWith("..")) entries.add(entry); \
        const pkgJson = path.join(real, "package.json"); \
        if (!fs.existsSync(pkgJson)) return; \
        const pkg = JSON.parse(fs.readFileSync(pkgJson, "utf8")); \
        const deps = [...Object.keys(pkg.dependencies || {}), ...Object.keys(pkg.optionalDependencies || {})]; \
        const parentNm = path.dirname(pkg.name && pkg.name.startsWith("@") ? path.dirname(real) : real); \
        for (const d of deps) { \
          const cand = path.join(parentNm, d); \
          if (fs.existsSync(cand)) walk(cand); \
        } \
      } \
      for (const r of extraRoots) walk(path.join(srcNm, r)); \
      for (const e of entries) { \
        const dst = path.join(dstPnpm, e); \
        if (!fs.existsSync(dst)) fs.cpSync(path.join(srcPnpm, e), dst, { recursive: true, verbatimSymlinks: true }); \
      } \
      for (const r of extraRoots) { \
        const dstLink = path.join(dstNm, r); \
        fs.mkdirSync(path.dirname(dstLink), { recursive: true }); \
        if (!fs.existsSync(dstLink)) fs.symlinkSync(fs.readlinkSync(path.join(srcNm, r)), dstLink); \
      } \
      fs.mkdirSync(path.join(dstNm, ".bin"), { recursive: true }); \
      const prismaBin = path.join(dstNm, ".bin/prisma"); \
      fs.rmSync(prismaBin, { force: true }); \
      fs.symlinkSync("../prisma/build/index.js", prismaBin); \
      let clientQueryEngine = null; \
      for (const e of fs.readdirSync(dstPnpm)) { \
        const base = path.join(dstPnpm, e, "node_modules"); \
        if (e.startsWith("onnxruntime-node@")) { \
          const binBase = path.join(base, "onnxruntime-node/bin"); \
          for (const napi of fs.readdirSync(binBase)) { \
            const napiDir = path.join(binBase, napi); \
            for (const plat of fs.readdirSync(napiDir)) { \
              if (plat !== "linux") fs.rmSync(path.join(napiDir, plat), { recursive: true, force: true }); \
              else for (const a of fs.readdirSync(path.join(napiDir, plat))) { \
                if (a !== process.arch) fs.rmSync(path.join(napiDir, plat, a), { recursive: true, force: true }); \
              } \
            } \
          } \
        } else if (e.startsWith("@prisma+client@")) { \
          const rt = path.join(base, "@prisma/client/runtime"); \
          if (fs.existsSync(rt)) { \
            for (const f of fs.readdirSync(rt)) { \
              if (f.includes("wasm") || f.endsWith(".map") || f.endsWith(".d.mts") || f.endsWith(".d.ts") || f.startsWith("react-native") || f.startsWith("edge") || f.startsWith("binary.")) { \
                fs.rmSync(path.join(rt, f), { force: true }); \
              } \
            } \
          } \
          const gen = path.join(base, ".prisma/client"); \
          if (fs.existsSync(gen)) { \
            for (const f of fs.readdirSync(gen)) { \
              if (f.includes("wasm") || f.endsWith(".d.ts")) fs.rmSync(path.join(gen, f), { force: true }); \
              else if (f.startsWith("libquery_engine-") && f.endsWith(".so.node")) clientQueryEngine = path.join(gen, f); \
            } \
          } \
        } else if (e.startsWith("prisma@")) { \
          const pDir = path.join(base, "prisma"); \
          for (const f of fs.readdirSync(pDir)) { \
            if (f.startsWith("libquery_engine-") || f === "prisma-client") fs.rmSync(path.join(pDir, f), { recursive: true, force: true }); \
          } \
          const bDir = path.join(pDir, "build"); \
          if (fs.existsSync(bDir)) { \
            for (const f of fs.readdirSync(bDir)) { \
              if (f === "public" || f.startsWith("query_engine_bg.") || f.startsWith("query_compiler_bg.") || f === "schema_engine_bg.wasm") { \
                fs.rmSync(path.join(bDir, f), { recursive: true, force: true }); \
              } \
            } \
          } \
        } else if (e.startsWith("effect@")) { \
          const efDir = path.join(base, "effect"); \
          for (const sub of ["src", "dist/dts", "dist/esm"]) fs.rmSync(path.join(efDir, sub), { recursive: true, force: true }); \
        } \
      } \
      if (!clientQueryEngine) throw new Error("Missing generated Prisma query engine in standalone output"); \
      let schemaEngineFound = false; \
      for (const e of fs.readdirSync(dstPnpm)) { \
        if (!e.startsWith("@prisma+engines@")) continue; \
        const eDir = path.join(dstPnpm, e, "node_modules/@prisma/engines"); \
        for (const f of fs.readdirSync(eDir)) { \
          if (f.startsWith("libquery_engine-") && f.endsWith(".so.node")) { \
            const dstEngine = path.join(eDir, f); \
            fs.rmSync(dstEngine, { force: true }); \
            fs.symlinkSync(path.relative(eDir, clientQueryEngine), dstEngine); \
          } else if (f.startsWith("schema-engine-")) { \
            schemaEngineFound = true; \
          } \
        } \
      } \
      if (!schemaEngineFound) throw new Error("Missing Prisma schema engine in standalone output"); \
      const req = createRequire(path.join(dstRoot, "package.json")); \
      for (const mod of ["next", "sharp", "@prisma/client", "bcryptjs", "onnxruntime-node", "@huggingface/tokenizers"]) { \
        const resolved = req.resolve(mod); \
        if (!resolved.startsWith(dstNm + path.sep)) throw new Error(`${mod} resolved outside standalone node_modules: ${resolved}`); \
      } \
      for (const reqPath of [ \
        path.join(dstNm, "prisma/build/index.js"), \
        path.join(dstNm, ".bin/prisma"), \
        path.join(dstNm, "onnxruntime-node/bin/napi-v6/linux", process.arch, "onnxruntime_binding.node"), \
      ]) { \
        if (!fs.existsSync(reqPath)) throw new Error(`Missing required standalone artifact: ${reqPath}`); \
      } \
    '

FROM base AS runner

ENV NODE_ENV=production

# Keep pnpm offline-safe for PR preview builds and ad-hoc `pnpm prisma` calls.
# Production startup (start.sh) invokes Node and the Prisma CLI directly.
ENV pnpm_config_verify_deps_before_run=false

# Layers run from the least to the most often changed, so a build that only
# changes application code reuses everything above the copies below.

# curl for the health check and ffmpeg for the frames that video thumbnails
# and link previews show.
RUN apt-get update && \
    apt-get install -y --no-install-recommends curl ffmpeg && \
    rm -rf /var/lib/apt/lists/*

RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 --gid nodejs nextjs && \
    mkdir -p /app/uploads && \
    chown nextjs:nodejs /app /app/uploads && \
    chmod 775 /app/uploads

RUN echo '#!/bin/bash' > /entrypoint.sh && \
    echo 'mkdir -p /app/uploads' >> /entrypoint.sh && \
    echo 'if [ "$(stat -c "%u:%g" /app/uploads)" != "$(id -u nextjs):$(id -g nextjs)" ]; then' >> /entrypoint.sh && \
    echo '  chown -R nextjs:nodejs /app/uploads' >> /entrypoint.sh && \
    echo 'fi' >> /entrypoint.sh && \
    echo 'chmod 775 /app/uploads' >> /entrypoint.sh && \
    echo 'exec su nextjs -s /bin/bash -c "$*"' >> /entrypoint.sh && \
    chmod +x /entrypoint.sh

# Keep the pinned pnpm cache from deps so PR preview builds (Dockerfile.preview)
# and ad-hoc container commands like `pnpm prisma` work without network access.
COPY --from=deps /usr/local/corepack /usr/local/corepack

# Each copy sets its owner. A chown over /app afterwards would store every
# file a second time.
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone/node_modules ./node_modules
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone/package.json ./package.json
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone/server.js ./server.js
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone/.next ./.next
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/prisma ./prisma
COPY --from=builder --chown=nextjs:nodejs /app/lib/email/defaults.json ./lib/email/defaults.json
COPY --from=builder --chown=nextjs:nodejs /app/lib/files/thumbnail-worker.mjs ./lib/files/thumbnail-worker.mjs
COPY --from=builder --chown=nextjs:nodejs /app/scripts/start.sh ./start.sh
COPY --from=builder --chown=nextjs:nodejs /app/scripts/migrate-config.js /app/scripts/hash-file-passwords.js ./scripts/
COPY --from=builder --chown=nextjs:nodejs /app/scripts/ocr ./scripts/ocr
COPY --from=builder --chown=nextjs:nodejs /app/scripts/visual-search ./scripts/visual-search

RUN chmod +x /app/start.sh

EXPOSE 3000

ENV PORT=3000
ENV HOSTNAME="0.0.0.0"
# Cap glibc malloc arenas on multi-core hosts to curb native RSS bloat across
# sharp, onnxruntime-node, and the Prisma query engine.
ENV MALLOC_ARENA_MAX=2

# Failed checks don't count for the first 150 seconds: start.sh tries the
# database up to 30 times, and each failed try takes about 2 seconds before
# its 2-second pause, so the wait alone can last 2 minutes before migrations.
HEALTHCHECK --interval=10s --timeout=3s --start-period=150s --retries=3 \
  CMD curl -f http://localhost:3000/api/health || exit 1

# Keep release identity available to server-side settings and update checks.
# These come last because a rolling build changes them on every commit.
ARG FLARE_RELEASE_CHANNEL=stable
ARG FLARE_COMMIT_SHA=
ENV FLARE_RELEASE_CHANNEL=$FLARE_RELEASE_CHANNEL
ENV FLARE_COMMIT_SHA=$FLARE_COMMIT_SHA

# The entrypoint script runs as root but switches to nextjs user
ENTRYPOINT ["/entrypoint.sh"]
CMD ["/app/start.sh"]
