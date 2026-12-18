import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tlaBin = resolve(
  root,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'tla.cmd' : 'tla'
)

if (!existsSync(tlaBin)) {
  console.error('Missing tla binary at', tlaBin)
  process.exit(1)
}

const args = process.argv.slice(2)
const workersFlagIndex = args.indexOf('--workers')
const workersValue =
  workersFlagIndex >= 0 ? args[workersFlagIndex + 1] : undefined
if (workersFlagIndex >= 0 && !/^[1-9]\d*$/.test(workersValue ?? '')) {
  console.error('Expected a positive integer after --workers')
  process.exit(1)
}
const workers = workersValue ?? '1'

const DEADLOCK_CHECKED_MODELS = new Set([
  'database-lock-ordering.tla.ts',
  'files-manage-storage.tla.ts',
  'runtime-interval-worker.tla.ts',
])

const DIRECT_MODULES = [
  'components/auth/security-api.ts',
  'components/customization/personal-appearance.ts',
  'components/dashboard/user-list-utils.ts',
  'components/file/checker-tone.ts',
  'components/file/viewer/types.ts',
  'components/media/media-utils.ts',
  'components/profile/tools/tool-catalog.ts',
  'components/roles/people.ts',
  'components/tags/tag-rules.ts',
  'lib/archives/shared.ts',
  'lib/audit/sanitize.ts',
  'lib/auth/security/policy.ts',
  'lib/auth/sign-in.ts',
  'lib/client/clipboard.ts',
  'lib/client/find.ts',
  'lib/client/handoff.ts',
  'lib/config/limits.ts',
  'lib/config/oidc.ts',
  'lib/customization/custom-code.ts',
  'lib/customization/favicon/index.ts',
  'lib/customization/logo.ts',
  'lib/documentation.ts',
  'lib/email/environment.ts',
  'lib/email/links.ts',
  'lib/embeds/crawlers.ts',
  'lib/files/content-disposition.ts',
  'lib/files/detect-language.ts',
  'lib/files/file-kind.ts',
  'lib/files/name.ts',
  'lib/files/paste-name.ts',
  'lib/http/byte-range.ts',
  'lib/http/errors.ts',
  'lib/http/pagination.ts',
  'lib/integrations/bearer-routes.ts',
  'lib/library/position.ts',
  'lib/library/timeline-layout.ts',
  'lib/library/timeline-memory.ts',
  'lib/mcp/key-permissions.ts',
  'lib/middleware/agent-sign-in.ts',
  'lib/oauth/cookies.ts',
  'lib/ocr/readable.ts',
  'lib/paste/insights.ts',
  'lib/permissions/policy.ts',
  'lib/permissions/settings.ts',
  'lib/security/paths.ts',
  'lib/security/public-origin.ts',
  'lib/setup/navigation.ts',
  'lib/startup/secrets.ts',
  'lib/storage/avatar-policy.ts',
  'lib/storage/missing.ts',
  'lib/storage/targets.ts',
  'lib/uploads/capacity.ts',
  'lib/uploads/clipboard.ts',
  'lib/uploads/display-name.ts',
  'lib/uploads/drop-entries.ts',
  'lib/uploads/link-formats.ts',
  'lib/uploads/resume-store.ts',
  'lib/uploads/speed.ts',
  'lib/users/account-policy.ts',
  'lib/users/export-shared.ts',
  'lib/users/public-id.ts',
  'lib/utils/size.ts',
]

function runBatch(label, files, extraArgs = []) {
  if (!files.length) return
  const started = Date.now()
  console.log(`\n==> TLA-ts: ${label} (${files.length} files)`)
  const result = spawnSync(
    tlaBin,
    ['-noGenerateSpecTE', '-workers', workers, ...extraArgs, ...files],
    { cwd: root, stdio: 'inherit' }
  )
  if (result.error) {
    console.error(result.error)
    process.exit(1)
  }
  if (result.status !== 0) {
    console.error(
      `\nTLA-ts failed in "${label}" with exit code ${result.status}`
    )
    process.exit(result.status ?? 1)
  }
  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  console.log(`==> Passed ${label} in ${seconds}s`)
}

const modelsOnly = args.includes('--models-only')
const directOnly = args.includes('--direct-only')
const explicit = args.filter(
  (arg, index) =>
    !arg.startsWith('--') &&
    (workersFlagIndex < 0 || index !== workersFlagIndex + 1)
)

if (explicit.length) {
  const selectedDeadlock = explicit.filter((file) =>
    DEADLOCK_CHECKED_MODELS.has(basename(file))
  )
  const selectedStandard = explicit.filter(
    (file) => !DEADLOCK_CHECKED_MODELS.has(basename(file))
  )
  runBatch('selected deadlock-checked models', selectedDeadlock, [
    '-checkDeadlock',
  ])
  runBatch('selected files', selectedStandard)
  process.exit(0)
}

const verificationDir = join(root, 'verification')
const allModels = readdirSync(verificationDir)
  .filter((name) => name.endsWith('.tla.ts'))
  .sort()

const deadlockModels = allModels
  .filter((name) => DEADLOCK_CHECKED_MODELS.has(name))
  .map((name) => join('verification', name))
const standardModels = allModels
  .filter((name) => !DEADLOCK_CHECKED_MODELS.has(name))
  .map((name) => join('verification', name))

const startedAll = Date.now()

if (!directOnly) {
  runBatch('deadlock-checked formal models', deadlockModels, ['-checkDeadlock'])
  runBatch('formal models', standardModels)
}

if (!modelsOnly) {
  runBatch('direct pure TypeScript modules', DIRECT_MODULES)
}

const totalSeconds = ((Date.now() - startedAll) / 1000).toFixed(1)
console.log(`\nAll TLA-ts verification checks passed in ${totalSeconds}s.`)
