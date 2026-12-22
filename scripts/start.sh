#!/bin/sh

# In the image this script is PID 1 until it starts Flare, and PID 1 ignores a
# signal it has no trap for. The database work runs in the background so a stop
# reaches it right away: it gives up waiting for the database, or finishes the
# migration it is in and applies no other.
stop() {
    kill -TERM $! 2>/dev/null && wait $!
    exit "$1"
}
trap 'stop 143' TERM
trap 'stop 130' INT

echo "Starting initialization..."
bun /app/dist/server/prepare.mjs &
wait $!
status=$?
if [ "$status" -ne 0 ]; then
    exit "$status"
fi

echo "Starting the application..."
exec bun /app/dist/server/index.mjs
