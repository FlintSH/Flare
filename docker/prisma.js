#!/usr/bin/env bun
/**
 * Answers `bun x prisma` in the image, which has no Prisma CLI: its engine
 * alone is larger than all of Flare's own files. The image has this file at
 * node_modules/prisma/build/index.js, where the CLI was, because start
 * commands of people's own call that path. lib/database/migrations/commands.ts
 * lists the commands it knows.
 */
process.argv.splice(2, 0, 'prisma')
import('../../../dist/server/prepare.mjs')
