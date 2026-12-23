import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import {
  printError,
  runPrismaCommand,
} from '@/lib/database/migrations/commands'
import { DatabaseError } from '@/lib/database/migrations/connection'
import { ScriptError } from '@/lib/database/migrations/runner'

const URL_WITH_PASSWORD = 'postgresql://flare:hunter2@db:5432/flare'

let printed: string[] = []
beforeEach(() => {
  printed = []
  vi.spyOn(console, 'error').mockImplementation((line) => printed.push(line))
})
afterEach(() => vi.restoreAllMocks())

it.each([
  [['migrate', 'diff', '--from-url', URL_WITH_PASSWORD], 'migrate diff'],
  [['db', 'pull', `--url=${URL_WITH_PASSWORD}`], 'db pull'],
  [['studio', '--port', '5555'], 'studio'],
  [['generate'], 'generate'],
  [['--version'], '--version'],
  [[`--url=${URL_WITH_PASSWORD}`, 'studio'], '--url'],
])(
  'answers %j with one sentence and none of its values',
  async (args, name) => {
    expect(await runPrismaCommand(args, '/app')).toBe(1)
    expect(printed).toEqual([
      `The Flare image has no \`prisma ${name}\`; run it with DATABASE_URL set in a checkout of Flare's source (https://github.com/FlintSH/Flare) after \`bun install\`.`,
    ])
  }
)

it.each([
  [['migrate', 'status', '--what'], '--what'],
  // Taken by another command, so it must not pass as if it had an effect here.
  [['migrate', 'deploy', '--url', URL_WITH_PASSWORD], '--url'],
  [['migrate', 'deploy', `--url=${URL_WITH_PASSWORD}`], '--url'],
  [['migrate', 'status', '--applied', '1_first'], '--applied'],
  [['db', 'execute', '--stdin', '--rolled-back', '1_first'], '--rolled-back'],
  [['migrate', 'deploy', URL_WITH_PASSWORD], 'takes nothing but options'],
])('refuses %j and lists what it knows', async (args, problem) => {
  expect(await runPrismaCommand(args, '/app')).toBe(1)
  expect(printed).toEqual([expect.stringContaining(problem)])
  expect(printed[0]).toContain('bun x prisma migrate resolve --applied NAME')
  expect(printed[0]).not.toContain('hunter2')
})

it('says on which line a script failed, not what it says there', () => {
  printError(
    new ScriptError(new DatabaseError('42704', 'role "a" does not exist'), {
      text: `ALTER ROLE a PASSWORD 'hunter2'`,
      line: 3,
      words: ['alter', 'role', 'a'],
    })
  )
  expect(printed).toEqual([
    `Error: 42704

ERROR: role "a" does not exist

The statement starts on line 3 of the script.
`,
  ])
})
