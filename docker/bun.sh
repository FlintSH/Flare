#!/bin/sh
# Writes the image's Bun to a folder: bun.ts compiled into Bun's runtime, and
# the other names the image has it under.
#
#   bun.sh OUT [ARGUMENT...]
#
# The other arguments go to `bun build`. scripts/build-server.ts names Flare's
# server there, which then is in the same file.
set -eu

mkdir -p "$1"
out=$(cd "$1" && pwd)
shift
bin=$out/usr/local/bin
# Programs that ask for Node.js find Bun here, as in Bun's own image. PATH has
# this folder last.
node=$out/usr/local/bun-node-fallback-bin
mkdir -p "$bin" "$node"

# Bun reads .env, bunfig.toml, package.json and tsconfig.json where a program
# starts. A compiled file only does with these options, and without the one for
# package.json it doesn't find packages that have "exports".
bun build --compile --trim \
  --compile-autoload-bunfig --compile-autoload-dotenv \
  --compile-autoload-package-json --compile-autoload-tsconfig \
  --outfile "$bin/bun" "$(dirname "$0")/bun.ts" "$@"
# Bun holds the source maps itself and also writes them next to the file.
rm -f "$bin"/*.map
ln -s bun "$bin/bunx"
ln -s ../bin/bun "$node/node"
