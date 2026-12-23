#!/bin/sh
set -eu

# Preview startup defaults. PR code can alter these; they are not a security
# boundary for the external gateway or deployment controller.
cd /app
bun /preview/seed.cjs --check-environment

# Everything is baked into the image. Never install or generate here; startup
# must also work with runtime egress denied.
if [ -f /app/dist/server/prepare.mjs ]; then
  # Waits for the database, then migrates it and stores the default settings.
  bun /app/dist/server/prepare.mjs
else
  # Images of pull requests from before prepare.mjs bring the Prisma CLI.
  PRISMA_CLI="/app/node_modules/prisma/build/index.js"
  export PRISMA_HIDE_UPDATE_MESSAGE=1
  export CHECKPOINT_DISABLE=1

  attempt=0
  until bun "$PRISMA_CLI" migrate deploy --schema /app/prisma/schema.prisma; do
    attempt=$((attempt + 1))
    if [ "$attempt" -ge 30 ]; then
      echo 'Preview database initialization failed; refusing to start.' >&2
      exit 1
    fi
    sleep 2
  done

  bun /app/scripts/migrate-config.js
  bun /app/scripts/hash-file-passwords.js
fi

# Ordinary Flare migrations leave a fresh database ready for first-run setup.
# The deployment controller owns lifetime and deletes app and PostgreSQL state.
exec bun /app/server.js
