#!/bin/sh

# start.ts readies the database when it needs it, and becomes the server.
exec bun /app/dist/server/start.mjs
