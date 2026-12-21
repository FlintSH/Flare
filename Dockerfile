# Stay on Bun 1.4.2 slim, the version CI uses, rather than the moving
# oven/bun:1-slim. The slim image has no compilers: every native dependency
# ships a prebuilt binary for linux/amd64 and linux/arm64.
FROM oven/bun:1.4.2-slim AS base
WORKDIR /app

# HUSKY=0 stops the prepare script from trying to install git hooks, since .git
# isn't part of the build context.
ENV HUSKY=0

# Prisma picks its engine by the OpenSSL it finds, when installing and when
# running. The certificates are for TLS to a database, to S3 and from curl.
RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates openssl && \
    rm -rf /var/lib/apt/lists/*

FROM base AS deps

COPY package.json bun.lock ./
COPY prisma ./prisma

# The postinstall script generates the Prisma client from prisma/.
RUN bun install --frozen-lockfile

# pnpm for preview wrappers from before Flare ran on Bun, which copied
# /usr/local/corepack and ran `pnpm prisma migrate deploy` under Node 24.
# Dockerfile.preview on main runs Bun and reads neither, and the runner has no
# Node.js to run pnpm, so this stage and its COPY below are safe to remove.
FROM node:24-bookworm-slim AS preview-corepack
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    COREPACK_HOME=/usr/local/corepack
RUN corepack enable pnpm && \
    corepack prepare pnpm@10.28.2 --activate && \
    chmod -R a+rX /usr/local/corepack

FROM deps AS builder

COPY . .

ENV NODE_ENV=production

# Flare's CI checks types in a job of its own and sets this to 1, so its image
# builds don't check them a second time. Leave it unset anywhere else.
ARG FLARE_SKIP_BUILD_TYPECHECK=
# Check types unless FLARE_SKIP_BUILD_TYPECHECK=1, build the Vite frontend
# (dist/client/) and Hono server bundle (dist/server/index.mjs), trace only the
# runtime packages actually imported by the server bundle plus startup/worker
# scripts (leaving out dev dependencies and client-only UI packages already
# bundled by Vite), and strip unused binaries, WASM engines, type declarations,
# and duplicate Prisma query engines.
RUN FLARE_SKIP_BUILD_TYPECHECK=$FLARE_SKIP_BUILD_TYPECHECK bun run build && \
    bun -e ' \
      const fs = require("node:fs"); \
      const path = require("node:path"); \
      const { builtinModules, createRequire } = require("node:module"); \
      const srcNm = "/app/node_modules"; \
      const dstRoot = "/app/prod-runtime"; \
      const dstNm = path.join(dstRoot, "node_modules"); \
      fs.rmSync(dstRoot, { recursive: true, force: true }); \
      fs.mkdirSync(dstNm, { recursive: true }); \
      fs.copyFileSync("/app/package.json", path.join(dstRoot, "package.json")); \
      const builtins = new Set([...builtinModules, ...builtinModules.map((m) => "node:" + m)]); \
      function collectServerModules(dir, out = []) { \
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) { \
          const full = path.join(dir, ent.name); \
          if (ent.isDirectory()) collectServerModules(full, out); \
          else if (ent.isFile() && ent.name.endsWith(".mjs")) out.push(full); \
        } \
        return out; \
      } \
      const serverFiles = collectServerModules("/app/dist/server"); \
      if (serverFiles.length === 0) throw new Error("No server .mjs bundles found under /app/dist/server"); \
      const roots = new Set(["prisma", "@prisma/client", "onnxruntime-node", "@huggingface/tokenizers", "sharp"]); \
      for (const file of serverFiles) { \
        const serverBundle = fs.readFileSync(file, "utf8"); \
        for (const re of [/\bfrom\s+["\x27]([^"\x27]+)["\x27]/g, /\bimport\s+["\x27]([^"\x27]+)["\x27]/g, /\bimport\(\s*["\x27]([^"\x27]+)["\x27]\s*\)/g]) { \
          for (const m of serverBundle.matchAll(re)) { \
            const spec = m[1]; \
            if (spec.startsWith(".") || spec.startsWith("/") || spec === "bun" || spec.startsWith("bun:") || builtins.has(spec) || spec === "vite" || spec.startsWith("vite/")) continue; \
            const pkg = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0]; \
            roots.add(pkg); \
          } \
        } \
      } \
      function matchesPlatform(arr, val) { \
        if (!Array.isArray(arr) || arr.length === 0) return true; \
        if (arr.includes("!" + val)) return false; \
        const pos = arr.filter((x) => !x.startsWith("!")); \
        return pos.length === 0 || pos.includes(val); \
      } \
      function isCompatibleOptional(pkgJson) { \
        return matchesPlatform(pkgJson.os, "linux") && matchesPlatform(pkgJson.cpu, process.arch) && matchesPlatform(pkgJson.libc, "glibc"); \
      } \
      function resolvePkg(fromDir, depName) { \
        let cur = fromDir; \
        const stop = path.dirname(srcNm); \
        while (true) { \
          const cand = path.join(cur, "node_modules", depName); \
          if (fs.existsSync(path.join(cand, "package.json"))) return cand; \
          if (cur === stop || cur === path.dirname(cur)) break; \
          cur = path.dirname(cur); \
        } \
        const rootCand = path.join(srcNm, depName); \
        return fs.existsSync(path.join(rootCand, "package.json")) ? rootCand : null; \
      } \
      const visited = new Set(); \
      function walk(pkgDir, optional = false) { \
        const rel = path.relative(srcNm, pkgDir); \
        if (!rel || rel.startsWith("..")) return; \
        if (visited.has(rel)) return; \
        const pkgJsonPath = path.join(pkgDir, "package.json"); \
        if (!fs.existsSync(pkgJsonPath)) return; \
        const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8")); \
        if (optional && !isCompatibleOptional(pkg)) return; \
        visited.add(rel); \
        const dstDir = path.join(dstNm, rel); \
        fs.mkdirSync(path.dirname(dstDir), { recursive: true }); \
        const skipNm = path.join(pkgDir, "node_modules"); \
        fs.cpSync(pkgDir, dstDir, { recursive: true, verbatimSymlinks: true, filter: (s) => s !== skipNm }); \
        const peerMeta = pkg.peerDependenciesMeta || {}; \
        const peers = Object.keys(pkg.peerDependencies || {}).filter((d) => !peerMeta[d]?.optional); \
        const bundled = Array.isArray(pkg.bundledDependencies) ? pkg.bundledDependencies : Array.isArray(pkg.bundleDependencies) ? pkg.bundleDependencies : []; \
        for (const d of [...Object.keys(pkg.dependencies || {}), ...peers, ...bundled]) { \
          const depDir = resolvePkg(pkgDir, d); \
          if (depDir) walk(depDir, false); \
        } \
        for (const d of Object.keys(pkg.optionalDependencies || {})) { \
          const depDir = resolvePkg(pkgDir, d); \
          if (depDir) walk(depDir, true); \
        } \
      } \
      for (const r of roots) { \
        const rootDir = path.join(srcNm, r); \
        if (!fs.existsSync(path.join(rootDir, "package.json"))) throw new Error(`Missing traced root package in node_modules: ${r}`); \
        walk(rootDir, false); \
      } \
      const prismaGeneratedSrc = path.join(srcNm, ".prisma/client"); \
      if (!fs.existsSync(prismaGeneratedSrc)) throw new Error("Missing generated .prisma/client in node_modules"); \
      fs.mkdirSync(path.join(dstNm, ".prisma"), { recursive: true }); \
      fs.cpSync(prismaGeneratedSrc, path.join(dstNm, ".prisma/client"), { recursive: true, verbatimSymlinks: true }); \
      fs.mkdirSync(path.join(dstNm, ".bin"), { recursive: true }); \
      const prismaBin = path.join(dstNm, ".bin/prisma"); \
      fs.rmSync(prismaBin, { force: true }); \
      fs.symlinkSync("../prisma/build/index.js", prismaBin); \
      const ortBinBase = path.join(dstNm, "onnxruntime-node/bin"); \
      if (fs.existsSync(ortBinBase)) { \
        for (const napi of fs.readdirSync(ortBinBase)) { \
          const napiDir = path.join(ortBinBase, napi); \
          for (const plat of fs.readdirSync(napiDir)) { \
            if (plat !== "linux") fs.rmSync(path.join(napiDir, plat), { recursive: true, force: true }); \
            else for (const a of fs.readdirSync(path.join(napiDir, plat))) { \
              if (a !== process.arch) fs.rmSync(path.join(napiDir, plat, a), { recursive: true, force: true }); \
            } \
          } \
        } \
      } \
      const prismaRt = path.join(dstNm, "@prisma/client/runtime"); \
      if (fs.existsSync(prismaRt)) { \
        for (const f of fs.readdirSync(prismaRt)) { \
          if (f.includes("wasm") || f.endsWith(".map") || f.endsWith(".d.mts") || f.endsWith(".d.ts") || f.startsWith("react-native") || f.startsWith("edge") || f.startsWith("binary.")) { \
            fs.rmSync(path.join(prismaRt, f), { force: true }); \
          } \
        } \
      } \
      let clientQueryEngine = null; \
      const prismaGen = path.join(dstNm, ".prisma/client"); \
      if (fs.existsSync(prismaGen)) { \
        for (const f of fs.readdirSync(prismaGen)) { \
          if (f.includes("wasm") || f.endsWith(".d.ts")) fs.rmSync(path.join(prismaGen, f), { force: true }); \
          else if (f.startsWith("libquery_engine-") && f.endsWith(".so.node")) clientQueryEngine = path.join(prismaGen, f); \
        } \
      } \
      const prismaDir = path.join(dstNm, "prisma"); \
      if (fs.existsSync(prismaDir)) { \
        for (const f of fs.readdirSync(prismaDir)) { \
          if (f.startsWith("libquery_engine-") || f === "prisma-client") fs.rmSync(path.join(prismaDir, f), { recursive: true, force: true }); \
        } \
        const bDir = path.join(prismaDir, "build"); \
        if (fs.existsSync(bDir)) { \
          for (const f of fs.readdirSync(bDir)) { \
            if (f === "public" || f.startsWith("query_engine_bg.") || f.startsWith("query_compiler_bg.") || f === "schema_engine_bg.wasm") { \
              fs.rmSync(path.join(bDir, f), { recursive: true, force: true }); \
            } \
          } \
        } \
      } \
      for (const efDir of [path.join(dstNm, "effect"), path.join(dstNm, "@prisma/config/node_modules/effect")]) { \
        if (!fs.existsSync(efDir)) continue; \
        for (const sub of ["src", "dist/dts", "dist/esm"]) fs.rmSync(path.join(efDir, sub), { recursive: true, force: true }); \
      } \
      const lucideUmd = path.join(dstNm, "lucide-react/dist/umd"); \
      if (fs.existsSync(lucideUmd)) fs.rmSync(lucideUmd, { recursive: true, force: true }); \
      function stripNonRuntimeFiles(dir) { \
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) { \
          const full = path.join(dir, ent.name); \
          if (ent.isSymbolicLink()) continue; \
          if (ent.isDirectory()) stripNonRuntimeFiles(full); \
          else if (ent.name.endsWith(".d.ts") || ent.name.endsWith(".d.mts") || ent.name.endsWith(".d.cts") || ent.name.endsWith(".map")) { \
            fs.rmSync(full, { force: true }); \
          } \
        } \
      } \
      stripNonRuntimeFiles(dstNm); \
      if (!clientQueryEngine) throw new Error("Missing generated Prisma query engine in runtime output"); \
      let schemaEngineFound = false; \
      for (const eDir of [path.join(dstNm, "@prisma/engines"), path.join(dstNm, "prisma/node_modules/@prisma/engines")]) { \
        if (!fs.existsSync(eDir)) continue; \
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
      if (!schemaEngineFound) throw new Error("Missing Prisma schema engine in runtime output"); \
      for (const r of roots) { \
        const resolvedDir = fs.realpathSync(path.join(dstNm, r)); \
        if (!resolvedDir.startsWith(dstNm + path.sep)) throw new Error(`${r} resolved outside runtime node_modules: ${resolvedDir}`); \
      } \
      const req = createRequire(path.join(dstRoot, "package.json")); \
      for (const mod of ["hono", "sharp", "@prisma/client", ".prisma/client/default", "onnxruntime-node", "@huggingface/tokenizers"]) { \
        const resolved = req.resolve(mod); \
        if (!resolved.startsWith(dstNm + path.sep)) throw new Error(`${mod} resolved outside runtime node_modules: ${resolved}`); \
      } \
      for (const reqPath of [ \
        "/app/dist/server/index.mjs", \
        "/app/dist/client/.vite/manifest.json", \
        path.join(dstNm, "prisma/build/index.js"), \
        path.join(dstNm, ".bin/prisma"), \
        path.join(dstNm, "onnxruntime-node/bin/napi-v6/linux", process.arch, "onnxruntime_binding.node"), \
      ]) { \
        if (!fs.existsSync(reqPath)) throw new Error(`Missing required runtime artifact: ${reqPath}`); \
      } \
    '

FROM base AS runner

ENV NODE_ENV=production

# Layers run from the least to the most often changed, so a build that only
# changes application code reuses everything above the copies below.

# curl for the health check and ffmpeg for the frames that video thumbnails
# and link previews show.
RUN apt-get update && \
    apt-get install -y --no-install-recommends curl ffmpeg && \
    rm -rf /var/lib/apt/lists/*

# Keep the nextjs:nodejs (1001:1001) user/group for seamless ownership
# compatibility with existing /app/uploads volumes.
RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 --gid nodejs nextjs && \
    mkdir -p /app/uploads /app/tmp && \
    chown nextjs:nodejs /app /app/uploads /app/tmp && \
    chmod 775 /app/uploads /app/tmp

# The entrypoint prepares the directories as root, then setpriv replaces it
# with the command as nextjs. su stayed behind as PID 1 and, on docker stop's
# SIGTERM, gave the command 2 seconds before killing it. Now the command is
# PID 1 and gets the signal itself, so Flare finishes its open requests. The
# exports keep the values su set.
RUN echo '#!/bin/bash' > /entrypoint.sh && \
    echo 'mkdir -p /app/uploads /app/tmp' >> /entrypoint.sh && \
    echo 'if [ "$(stat -c "%u:%g" /app/uploads)" != "$(id -u nextjs):$(id -g nextjs)" ]; then' >> /entrypoint.sh && \
    echo '  chown -R nextjs:nodejs /app/uploads' >> /entrypoint.sh && \
    echo 'fi' >> /entrypoint.sh && \
    echo 'if [ "$(stat -c "%u:%g" /app/tmp)" != "$(id -u nextjs):$(id -g nextjs)" ]; then' >> /entrypoint.sh && \
    echo '  chown -R nextjs:nodejs /app/tmp' >> /entrypoint.sh && \
    echo 'fi' >> /entrypoint.sh && \
    echo 'chmod 775 /app/uploads /app/tmp' >> /entrypoint.sh && \
    echo 'export HOME=/home/nextjs USER=nextjs LOGNAME=nextjs SHELL=/bin/bash' >> /entrypoint.sh && \
    echo 'exec setpriv --reuid=nextjs --regid=nodejs --init-groups -- "$@"' >> /entrypoint.sh && \
    chmod +x /entrypoint.sh

# Each copy sets its owner. A chown over /app afterwards would store every
# file a second time.
COPY --from=builder --chown=nextjs:nodejs /app/prod-runtime/node_modules ./node_modules
COPY --from=builder --chown=nextjs:nodejs /app/package.json ./package.json
COPY --from=builder --chown=nextjs:nodejs /app/dist/server ./dist/server
COPY --from=builder --chown=nextjs:nodejs /app/dist/client ./dist/client
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/prisma ./prisma
COPY --from=builder --chown=nextjs:nodejs /app/lib/email/defaults.json ./lib/email/defaults.json
COPY --from=builder --chown=nextjs:nodejs /app/lib/files/thumbnail-worker.mjs ./lib/files/thumbnail-worker.mjs
COPY --from=builder --chown=nextjs:nodejs /app/scripts/start.sh ./start.sh
COPY --from=builder --chown=nextjs:nodejs /app/scripts/migrate-config.js /app/scripts/hash-file-passwords.js ./scripts/
COPY --from=builder --chown=nextjs:nodejs /app/scripts/ocr ./scripts/ocr
COPY --from=builder --chown=nextjs:nodejs /app/scripts/visual-search ./scripts/visual-search

# Keep /app/server.js as a symlink to the server entrypoint so custom startup
# overrides invoking `bun /app/server.js`, or `node /app/server.js`, which the
# base image's node shim runs with Bun, continue to work.
COPY --from=preview-corepack /usr/local/corepack /usr/local/corepack
RUN chmod +x /app/start.sh && ln -s /app/dist/server/index.mjs /app/server.js

EXPOSE 3000

ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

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
