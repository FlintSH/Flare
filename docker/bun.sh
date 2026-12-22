#!/bin/sh
# Writes the image's Bun to a folder: bun.ts compiled into Bun's runtime, and
# the other names the image has it under. The Dockerfile runs this in Bun's own
# image and copies the folder into Flare's.
#
#   bun.sh OUT
set -eu

mkdir -p "$1"
out=$(cd "$1" && pwd)
bin=$out/usr/local/bin
# Programs that ask for Node.js find Bun here, as in Bun's own image. PATH has
# this folder last.
node=$out/usr/local/bun-node-fallback-bin
mkdir -p "$bin" "$node"

# Bun reads .env, bunfig.toml, package.json and tsconfig.json where a program
# starts. A compiled file only does with these options, and without the one for
# package.json it doesn't find packages that have "exports".
cd "$(dirname "$0")"
bun build --compile --trim \
  --compile-autoload-bunfig --compile-autoload-dotenv \
  --compile-autoload-package-json --compile-autoload-tsconfig \
  --outfile "$bin/bun" bun.ts
ln -s bun "$bin/bunx"
ln -s ../bin/bun "$node/node"
