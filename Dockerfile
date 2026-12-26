# Flare's image starts empty and gets only what Flare runs: a shell and a few
# libraries from Debian, Bun without its developer tools, a small ffmpeg and
# curl, the packages with native code, and Flare itself. The stages below make
# these parts next to each other, each in a folder under /layer that has them at
# their place in the image. The last stage copies the folders into nothing.
#
# Every folder becomes a layer, and an update downloads only layers that
# changed. The same files have to give the same layer for that, so each stage
# ends by setting one fixed time on them.

# Stay on Bun 1.5.0 slim, the version CI uses, rather than the moving
# oven/bun:1-slim. The slim image has no compilers: every native dependency
# ships a prebuilt binary for linux/amd64 and linux/arm64.
FROM oven/bun:1.5.0-slim AS base
WORKDIR /app

# HUSKY=0 stops the prepare script from trying to install git hooks, since .git
# isn't part of the build context.
ENV HUSKY=0

# Prisma picks its engine by the OpenSSL it finds when it is installed.
RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates openssl && \
    rm -rf /var/lib/apt/lists/*

FROM base AS deps

COPY package.json bun.lock ./
COPY prisma ./prisma

# The postinstall script generates the Prisma client from prisma/.
RUN bun install --frozen-lockfile

FROM deps AS deps-arm64

# On amd64, npm's onnxruntime also holds the WebGPU backend, 18 MB that Flare
# never uses. The release of the same version on GitHub is built without it. If
# the version check fails after an update, set the new version and checksum.
FROM deps AS deps-amd64
ARG ORT=1.31.1
ADD --checksum=sha256:c849e36a1ef3e22d4ff217b9d1ce4a3cf5b9467b975610913ae959ad5b16bdc9 \
  https://github.com/microsoft/onnxruntime/releases/download/v${ORT}/onnxruntime-linux-x64-${ORT}.tgz /tmp/ort.tgz
RUN cd node_modules/onnxruntime-node && \
    grep -F "\"version\": \"$ORT\"" package.json && \
    tar -xzOf /tmp/ort.tgz "onnxruntime-linux-x64-$ORT/lib/libonnxruntime.so.$ORT" > ort.so && \
    mv ort.so bin/napi-v6/linux/x64/libonnxruntime.so.1

# sharp, onnxruntime and Prisma's engine, which hold native code. Every other
# package is part of the server's bundle. They change at different times, so
# each is a layer of its own.
FROM deps-${TARGETARCH} AS packages

COPY docker/native-packages.ts ./docker/
RUN bun docker/native-packages.ts /layer/sharp/app/node_modules && \
    mkdir -p /layer/onnxruntime/app/node_modules \
      /layer/prisma/app/node_modules/.prisma/client && \
    mv /layer/sharp/app/node_modules/onnxruntime-* \
      /layer/onnxruntime/app/node_modules/ && \
    cp node_modules/.prisma/client/libquery_engine-*.so.node \
      /layer/prisma/app/node_modules/.prisma/client/ && \
    chown -hR 1001:1001 /layer/*/app && \
    find /layer -exec touch -hd @1767225600 {} +

FROM deps AS builder

COPY . .

ENV NODE_ENV=production

# Flare's CI checks types in a job of its own and sets this to 1, so its image
# builds don't check them a second time. Leave it unset anywhere else.
ARG FLARE_SKIP_BUILD_TYPECHECK=
RUN FLARE_SKIP_BUILD_TYPECHECK=$FLARE_SKIP_BUILD_TYPECHECK bun run build

# Flare's own files. public/ rarely changes and gets its own layer. server.js,
# the Prisma command and the two scripts, which now prepare the whole database,
# are where earlier images had them, for start commands that people wrote.
RUN mkdir -p /layer/public/app /layer/app/app/scripts \
      /layer/app/app/node_modules/.bin \
      /layer/app/app/node_modules/prisma/build && \
    mv public /layer/public/app/ && \
    mv dist prisma package.json scripts/start.sh /layer/app/app/ && \
    ln -s ../dist/server/prepare.mjs /layer/app/app/scripts/migrate-config.js && \
    ln -s ../dist/server/prepare.mjs \
      /layer/app/app/scripts/hash-file-passwords.js && \
    mv docker/prisma.js /layer/app/app/node_modules/prisma/build/index.js && \
    ln -s ../prisma/build/index.js /layer/app/app/node_modules/.bin/prisma && \
    ln -s dist/server/index.mjs /layer/app/app/server.js && \
    chmod 755 /layer/app/app/start.sh && \
    chown -hR 1001:1001 /layer/*/app && \
    find /layer -exec touch -hd @1767225600 {} +

FROM base AS bun
COPY docker/bun.sh docker/bun.ts /build/
RUN /build/bun.sh /layer/bun && \
    find /layer -exec touch -hd @1767225600 {} +

FROM debian:trixie-slim AS ffmpeg
COPY docker/ffmpeg.sh /build/
RUN /build/ffmpeg.sh /layer/ffmpeg && \
    find /layer -exec touch -hd @1767225600 {} +

FROM debian:trixie-slim AS curl
COPY docker/curl.sh /build/
RUN /build/curl.sh /layer/curl && \
    find /layer -exec touch -hd @1767225600 {} +

FROM debian:trixie-slim AS system
# In front of the copies, so that it happens while ffmpeg compiles. The upgrade
# picks up security fixes newer than debian:trixie-slim.
RUN apt-get update && \
    apt-get upgrade -y && \
    apt-get install -y --no-install-recommends busybox ca-certificates libdav1d7
COPY --from=packages /layer/prisma/ /layer/onnxruntime/ /layer/sharp/ /
COPY --from=bun /layer/bun/ /
COPY --from=ffmpeg /layer/ffmpeg/ /
COPY --from=curl /layer/curl/ /
COPY docker/bin/ /build/bin/
COPY docker/rootfs.sh docker/entrypoint.sh /build/
RUN /build/rootfs.sh /layer/system \
      /app/node_modules /usr/bin/curl /usr/bin/ffmpeg /usr/local/bin/bun && \
    find /layer -exec touch -hd @1767225600 {} +

FROM scratch

# The layers that change least for their size come first: Docker 28 and earlier
# also download everything above a changed one again.
COPY --from=packages /layer/prisma/ /
COPY --from=bun /layer/bun/ /
COPY --from=packages /layer/onnxruntime/ /
COPY --from=packages /layer/sharp/ /
COPY --from=ffmpeg /layer/ffmpeg/ /
COPY --from=curl /layer/curl/ /
COPY --from=system /layer/system/ /
COPY --from=builder /layer/public/ /
COPY --from=builder /layer/app/ /

# In front of the copies, this would create /app with the time of the build.
WORKDIR /app

# Programs that ask for Node.js find Bun in the last folder of PATH. The cache
# that is off holds compiled scripts, and the server is one already.
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/local/bun-node-fallback-bin \
    BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 \
    NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0

EXPOSE 3000

# Failed checks don't count for the first 150 seconds: Flare waits up to two
# minutes for the database before it applies migrations. Until one succeeds,
# Docker checks every second rather than at its default of 5 or 10.
HEALTHCHECK --interval=10s --timeout=3s --start-period=150s --start-interval=1s --retries=3 \
  CMD ["healthcheck"]

# The entrypoint runs as root and turns into the command as nextjs.
ENTRYPOINT ["/entrypoint.sh"]
CMD ["/app/start.sh"]

LABEL org.opencontainers.image.title=Flare \
      org.opencontainers.image.source=https://github.com/FlintSH/Flare

# Keep release identity available to server-side settings and update checks.
# These come last because a rolling build changes them on every commit.
ARG FLARE_RELEASE_CHANNEL=stable
ARG FLARE_COMMIT_SHA=
ENV FLARE_RELEASE_CHANNEL=$FLARE_RELEASE_CHANNEL \
    FLARE_COMMIT_SHA=$FLARE_COMMIT_SHA
