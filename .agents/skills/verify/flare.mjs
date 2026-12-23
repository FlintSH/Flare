// Runs this worktree's Flare on a database, a port and storage of its own.
// SKILL.md beside this file says when to use which command.
//
//   node .agents/skills/verify/flare.mjs up [KEY=VALUE ...]
//   node .agents/skills/verify/flare.mjs core [--browser firefox]
//   node .agents/skills/verify/flare.mjs media
//   node .agents/skills/verify/flare.mjs test [vitest arguments]
//   node .agents/skills/verify/flare.mjs status | down
//
// A supervisor in the background starts PostgreSQL and Flare and is the only
// one that ends them, through the handles it got when it started them. Nothing
// here looks up a process by number, name or port: on a shared machine the
// number can belong to somebody else by the time it is used.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(import.meta.url)
const ROOT = path.resolve(path.dirname(SCRIPT), '../../..')
const DOCKER_CHECK = path.join(ROOT, 'scripts/docker/verify')
/** Downloaded programs, shared by every worktree and kept between runs. */
const CACHE = path.join(os.homedir(), '.cache/flare-verify')
const POSTGRES = '17.5.0-beta.15'
/** A forgotten instance ends by itself. */
const LIFETIME_MS = 4 * 60 * 60 * 1000

const worktree = createHash('sha256').update(ROOT).digest('hex').slice(0, 8)
const PREFIX = `flare-verify-${worktree}-`
const folder = (name) => path.join(os.tmpdir(), PREFIX + name)
/**
 * Whether the instance's folder is a real one of ours. Everybody can write to
 * the temp directory, so a folder with the right name proves nothing.
 */
function ours(name) {
  const found = fs.lstatSync(folder(name), { throwIfNoEntry: false })
  return !!found?.isDirectory() && found.uid === process.getuid()
}
/** Every instance of this worktree that left a folder. */
const names = () =>
  fs
    .readdirSync(os.tmpdir())
    .filter((entry) => entry.startsWith(PREFIX))
    .map((entry) => entry.slice(PREFIX.length))
    .filter(ours)

function fail(message) {
  console.error(message)
  process.exit(1)
}

/** Runs a program, shows what it said only if it failed, and then ends too. */
function run(program, args, options = {}) {
  const began = performance.now()
  const { status, signal, error, stdout, stderr } = spawnSync(program, args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 ** 2,
    ...options,
  })
  const name = `${path.basename(program)} ${args.join(' ')}`
  if (error || status !== 0)
    fail(`${stdout}\n${stderr}\n${name} failed: ${error ?? signal ?? status}`)
  console.log(`${name} (${((performance.now() - began) / 1000).toFixed(1)} s)`)
}

/** Unpacks an npm package into the cache without running its scripts. */
function fetched(name, version, finish = () => {}) {
  const home = path.join(CACHE, `${name.split('/').pop()}-${version}`)
  if (!fs.existsSync(home)) {
    // Another worktree may fetch the same one, so it appears only when whole.
    const partial = `${home}.${process.pid}`
    fs.mkdirSync(partial, { recursive: true })
    fs.writeFileSync(path.join(partial, 'package.json'), '{"private":true}')
    run(
      'npm',
      [
        'install',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--silent',
        `${name}@${version}`,
      ],
      { cwd: partial }
    )
    finish(path.join(partial, 'node_modules', name))
    try {
      fs.renameSync(partial, home)
    } catch {
      fs.rmSync(partial, { recursive: true })
    }
  }
  return path.join(home, 'node_modules', name)
}

/** The Bun that the image and CI use, and a PostgreSQL. */
function tools() {
  const target = `${process.platform}-${process.arch}`
  const wanted = /^FROM oven\/bun:([\d.]+)/m.exec(
    fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8')
  )[1]
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x64'
  const bun = path.join(
    fetched(`@oven/bun-${process.platform}-${arch}`, wanted),
    'bin'
  )
  fs.chmodSync(path.join(bun, 'bun'), 0o755)
  const postgres = path.join(
    fetched(`@embedded-postgres/${target}`, POSTGRES, (home) => {
      // The package lists its library links instead of containing them.
      const links = path.join(home, 'native/pg-symlinks.json')
      for (const { source, target: link } of JSON.parse(
        fs.readFileSync(links, 'utf8')
      )) {
        const at = path.join(home, link)
        fs.mkdirSync(path.dirname(at), { recursive: true })
        fs.symlinkSync(
          path.relative(path.dirname(at), path.join(home, source)),
          at
        )
      }
      for (const program of ['initdb', 'postgres'])
        fs.chmodSync(path.join(home, 'native/bin', program), 0o755)
    }),
    'native/bin'
  )
  return { bun, postgres }
}

/**
 * The environment for everything started here. It starts empty, so that a
 * DATABASE_URL or HOSTNAME from the caller's shell can't point Flare elsewhere.
 */
function environment({ bun }, extra = {}) {
  const kept = {}
  for (const name of ['HOME', 'USER', 'LANG', 'TMPDIR', 'LD_LIBRARY_PATH'])
    if (process.env[name]) kept[name] = process.env[name]
  return { ...kept, PATH: `${bun}:${process.env.PATH}`, ...extra }
}

const bunIn = ({ bun }) => path.join(bun, 'bun')

function freePort() {
  return new Promise((resolve, reject) => {
    // Without an address it has to be free on IPv4 and IPv6: browsers try
    // both for localhost.
    const probe = net.createServer().once('error', reject)
    probe.listen(0, () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

/** Asks a supervisor for something; undefined when there is none. */
async function ask(state, what) {
  try {
    const answer = await fetch(
      `http://127.0.0.1:${state.control}/${state.id}/${what}`,
      { method: 'POST' }
    )
    return answer.ok ? await answer.json() : undefined
  } catch {
    return undefined
  }
}

/** A JSON file's content; undefined when it is missing or half written. */
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}
const readState = (name) =>
  ours(name) ? readJson(path.join(folder(name), 'state.json')) : undefined

/** The instance called `name`, if it is running. */
async function find(name) {
  const state = readState(name)
  return state && (await ask(state, 'status')) ? state : undefined
}

/**
 * Starts an instance. `once` ties it to this command: it ends when the command
 * does, however that happens.
 */
async function start(
  name,
  kit,
  { server = true, once = false, extra = {} } = {}
) {
  const dir = folder(name)
  fs.rmSync(dir, { recursive: true, force: true })
  // Not recursive: that would accept a folder somebody else just made.
  fs.mkdirSync(dir, { mode: 0o700 })
  const [database, port] = [await freePort(), await freePort()]
  const state = {
    id: randomBytes(12).toString('hex'),
    name,
    dir,
    root: ROOT,
    kit,
    server,
    once,
    database: `postgresql://flare_test@127.0.0.1:${database}/`,
    databasePort: database,
    port,
    origin: `http://localhost:${port}`,
    extra,
    secret: randomBytes(32).toString('hex'),
  }
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state, null, 2))
  const log = fs.openSync(path.join(dir, 'supervisor.log'), 'a')
  const supervisor = spawn(process.execPath, [SCRIPT, 'supervise', name], {
    cwd: dir,
    detached: true,
    stdio: [once ? 'pipe' : 'ignore', log, log],
  })
  supervisor.unref()
  supervisor.stdin?.unref()
  const ready = path.join(dir, 'ready')
  for (let left = 600; left > 0; left--) {
    if (fs.existsSync(ready)) return readState(name)
    if (fs.existsSync(path.join(dir, 'failed'))) break
    await sleep(200)
  }
  for (const file of ['supervisor.log', 'postgres.log', 'server.log'])
    if (fs.existsSync(path.join(dir, file)))
      console.error(
        `--- ${file}\n${fs.readFileSync(path.join(dir, file), 'utf8').slice(-3000)}`
      )
  await stop(name)
  fail(`${name} did not start`)
}

async function stop(name) {
  const state = readState(name)
  if (!state) return false
  // Not state.dir: what gets deleted never depends on what a file says.
  const dir = folder(name)
  if (await ask(state, 'stop'))
    for (let left = 200; left > 0 && fs.existsSync(dir); left--)
      await sleep(200)
  // What is left when the supervisor itself was killed. PostgreSQL notices
  // within a minute that its folder is gone and ends.
  fs.rmSync(dir, { recursive: true, force: true })
  return true
}

/** The background process: starts everything and ends it. */
async function supervise(name) {
  const state = readState(name)
  const { kit } = state
  const dir = folder(name)
  const children = []
  let postgres
  let server
  let ending = false

  const launch = (program, args, log, options) => {
    const out = fs.openSync(path.join(dir, log), 'a')
    const started = spawn(program, args, {
      ...options,
      stdio: ['ignore', out, out],
    })
    fs.closeSync(out)
    started.over = new Promise((resolve) => {
      started.once('error', (error) => resolve(error.message))
      started.once('exit', (code, signal) => resolve(signal ?? code))
    })
    children.push(started)
    return started
  }
  /** Ends a child with `signal`, and with SIGKILL when that takes too long. */
  const end = async (child, signal, seconds) => {
    child.kill(signal)
    const late = sleep(seconds * 1000, 'late', { ref: false })
    if ((await Promise.race([child.over, late])) === 'late')
      child.kill('SIGKILL')
    await child.over
  }
  const finish = async (status) => {
    if (ending) return
    ending = true
    for (const child of children.reverse())
      // SIGINT makes PostgreSQL drop its connections and stop.
      if (child.exitCode === null && child.signalCode === null)
        await end(child, child === postgres ? 'SIGINT' : 'SIGTERM', 15)
    fs.rmSync(dir, { recursive: true, force: true })
    process.exit(status)
  }
  const broken = (error) => {
    console.error(error)
    fs.writeFileSync(path.join(dir, 'failed'), '')
    // `start` still has to read the logs, and then says stop.
    setTimeout(() => finish(1), 60_000)
  }

  const env = environment(kit, {
    NODE_ENV: 'production',
    DATABASE_URL: `${state.database}flare`,
    NEXTAUTH_URL: state.origin,
    NEXTAUTH_SECRET: state.secret,
    PORT: String(state.port),
    FLARE_LISTEN_HOST: '127.0.0.1',
    // Tiny stand-ins, or the first picture makes Flare download real models.
    FLARE_OCR_MODEL_DIR: path.join(DOCKER_CHECK, 'models/ocr'),
    FLARE_VISUAL_SEARCH_MODEL_DIR: path.join(DOCKER_CHECK, 'models/visual'),
    ...state.extra,
  })
  const cwd = path.join(dir, 'app')

  async function serve() {
    const script = (file) => path.join(cwd, 'dist/server', file)
    // As scripts/start.sh does it in the image.
    const prepared = await launch(
      bunIn(kit),
      [script('prepare.mjs')],
      'server.log',
      { cwd, env }
    ).over
    if (prepared !== 0) throw new Error(`prepare.mjs ended with ${prepared}`)
    server = launch(bunIn(kit), [script('index.mjs')], 'server.log', {
      cwd,
      env,
    })
    let ended
    server.over.then((how) => (ended = how))
    for (let left = 300; left > 0; left--) {
      if (ended !== undefined) throw new Error(`Flare ended with ${ended}`)
      const health = await fetch(`${state.origin}/api/health`).catch(() => {})
      if (health?.ok) return
      await sleep(200)
    }
    throw new Error('Flare did not become healthy')
  }

  const control = http.createServer(async (request, response) => {
    const [, id, what] = request.url.split('/')
    if (id !== state.id) return response.writeHead(404).end()
    const answer = (body) => response.end(JSON.stringify(body))
    if (what === 'stop') {
      answer({})
      return finish(0)
    }
    if (what === 'restart')
      try {
        await end(server, 'SIGTERM', 15)
        await serve()
      } catch (error) {
        return answer({ error: error.message })
      }
    answer({ serving: server?.exitCode === null })
  })
  await new Promise((resolve) => control.listen(0, '127.0.0.1', resolve))
  state.control = control.address().port
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state, null, 2))
  process.on('SIGTERM', () => finish(0))
  process.on('SIGINT', () => finish(0))
  setTimeout(() => finish(0), LIFETIME_MS)
  if (state.once) process.stdin.on('close', () => finish(0)).resume()

  try {
    const data = path.join(dir, 'pg')
    const locale = { ...env, LC_ALL: 'C' }
    execFileSync(
      path.join(kit.postgres, 'initdb'),
      [
        '-D',
        data,
        '-U',
        'flare_test',
        '--auth=trust',
        '-E',
        'UTF8',
        '--no-sync',
      ],
      { env: locale }
    )
    const settings = {
      port: state.databasePort,
      listen_addresses: '127.0.0.1',
      // Its path may only be 107 bytes long, and nothing here needs it.
      unix_socket_directories: '',
      max_connections: 200,
      fsync: 'off',
    }
    postgres = launch(
      path.join(kit.postgres, 'postgres'),
      [
        '-D',
        data,
        ...Object.entries(settings).flatMap(([key, value]) => [
          '-c',
          `${key}=${value}`,
        ]),
      ],
      'postgres.log',
      { env: locale }
    )
    sql(state, 'postgres', ['CREATE DATABASE flare'])
    if (state.server) {
      // Flare keeps uploads/ and tmp/ in its working directory, so it gets one
      // that isn't the checkout. A .env stays behind.
      fs.mkdirSync(cwd)
      for (const entry of [
        'dist',
        'node_modules',
        'package.json',
        'prisma',
        'public',
        'scripts',
      ])
        fs.symlinkSync(path.join(ROOT, entry), path.join(cwd, entry))
      for (const own of ['uploads', 'tmp']) fs.mkdirSync(path.join(cwd, own))
      await serve()
    }
    fs.writeFileSync(path.join(dir, 'ready'), '')
  } catch (error) {
    broken(error)
  }
}

/** Runs statements one by one; the package has no psql. */
function sql(state, database, statements) {
  execFileSync(
    bunIn(state.kit),
    [
      '-e',
      `const { url, statements } = JSON.parse(process.env.WORK)
       for (let left = 100; ; left--) {
         const sql = new Bun.SQL(url, { max: 1 })
         try { await sql.unsafe('SELECT 1') } catch (error) {
           if (!left) throw error
           await Bun.sleep(200)
           continue
         }
         for (const statement of statements) await sql.unsafe(statement)
         break
       }
       process.exit(0)`,
    ],
    {
      env: environment(state.kit, {
        WORK: JSON.stringify({ url: state.database + database, statements }),
      }),
    }
  )
}

function install(kit) {
  const env = environment(kit)
  run(bunIn(kit), ['install', '--frozen-lockfile'], { env })
  if (!fs.existsSync(path.join(ROOT, 'docs/site/node_modules/playwright')))
    run('npm', ['ci', '--prefix', 'docs/site', '--no-audit', '--no-fund'], {
      env,
    })
}

function build(kit) {
  const env = environment(kit)
  install(kit)
  // One build at a time on this machine, whichever worktree it is for.
  const lock = path.join(CACHE, 'build.lock')
  if (spawnSync('flock', ['--version']).status === 0)
    run('flock', [lock, bunIn(kit), 'run', 'build'], { env })
  else run(bunIn(kit), ['run', 'build'], { env })
}

function describe(state) {
  console.log(`
Flare     ${state.origin}
Database  ${state.database}flare
Folder    ${state.dir}   (server.log, app/uploads)`)
}

/** What CI's Test step gives the suites, pointed at our PostgreSQL. */
function suites(state) {
  const workflow = fs.readFileSync(
    path.join(ROOT, '.github/workflows/code-quality.yml'),
    'utf8'
  )
  const variables = Object.fromEntries(
    [...workflow.matchAll(/(FLARE_\w+_DATABASE_URL): \S+\/(\w+)/g)].map(
      ([, name, database]) => [name, state.database + database]
    )
  )
  const databases = /for database in ([\w\s]+?);/
    .exec(workflow)?.[1]
    .split(/\s+/)
  const underBun = /bun --bun x vitest run (.+)/.exec(workflow)?.[1].split(' ')
  if (!Object.keys(variables).length || !databases || !underBun)
    fail('code-quality.yml changed: suites() no longer finds its databases')
  return { variables, databases, underBun }
}

const commands = {
  async up(args) {
    const extra = Object.fromEntries(
      args.map((pair) => {
        const at = pair.indexOf('=')
        if (at < 1) fail(`${pair} is not KEY=VALUE`)
        return [pair.slice(0, at), pair.slice(at + 1)]
      })
    )
    const running = await find('main')
    if (running && args.length)
      fail('It is running: `down` first to change its settings')
    const kit = tools()
    build(kit)
    if (!running) return describe(await start('main', kit, { extra }))
    const answer = await ask(running, 'restart')
    if (!answer?.serving) fail(`Flare did not come back: ${answer?.error}`)
    console.log('Restarted with the new build and the same data.')
    describe(running)
  },

  async core(args) {
    const state = (await find('main')) ?? fail('Nothing is running: `up` first')
    const core = path.join(path.dirname(SCRIPT), 'core.mjs')
    const { status } = spawnSync(
      process.execPath,
      [core, state.origin, state.dir, ...args],
      { stdio: 'inherit' }
    )
    process.exit(status ?? 1)
  },

  async media() {
    if (!fs.existsSync(path.join(ROOT, 'dist/server/index.mjs')))
      fail('No build: `up` first')
    // It completes setup itself, so it needs an empty database.
    const state = await start(`media-${process.pid}`, tools(), {
      once: true,
      extra: { FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK: 'true' },
    })
    const { status } = spawnSync(
      process.execPath,
      [
        `${DOCKER_CHECK}.mjs`,
        state.origin,
        '--exec',
        'env',
        '--mount',
        DOCKER_CHECK,
      ],
      { cwd: ROOT, stdio: 'inherit', env: environment(state.kit) }
    )
    await stop(state.name)
    process.exit(status ?? 1)
  },

  async test(args) {
    const kit = tools()
    install(kit)
    const state = await start(`test-${process.pid}`, kit, {
      server: false,
      once: true,
    })
    const { variables, databases, underBun } = suites(state)
    const env = environment(kit, variables)
    run(bunIn(kit), ['--bun', 'x', 'prisma', 'migrate', 'deploy'], {
      env: { ...env, DATABASE_URL: `${state.database}flare` },
    })
    sql(
      state,
      'postgres',
      databases.map((name) => `CREATE DATABASE "${name}" TEMPLATE flare`)
    )
    // Some suites end processes. In here they only see their own.
    const cage =
      'bwrap --dev-bind / / --unshare-pid --proc /proc --die-with-parent --'
    const caged = spawnSync(`${cage} true`, { shell: true }).status === 0
    if (!caged) console.log('No bwrap: the suites can see other processes')
    const vitest = (program, rest) => {
      const [command, ...others] = [
        ...(caged ? cage.split(' ') : []),
        ...program,
        ...['run', '--silent=passed-only', ...rest],
      ]
      return spawnSync(command, others, { cwd: ROOT, env, stdio: 'inherit' })
        .status
    }
    const node = [path.join(ROOT, 'node_modules/.bin/vitest')]
    /** Runs suites and answers the files that failed, or null without a report. */
    const failures = (rest) => {
      const report = path.join(state.dir, 'tests.json')
      fs.rmSync(report, { force: true })
      const status = vitest(node, [
        ...['--reporter=default', '--reporter=json'],
        ...[`--outputFile.json=${report}`, ...rest],
      ])
      if (status === 0) return []
      const files = readJson(report)
        ?.testResults?.filter((file) => file.status === 'failed')
        .map((file) => path.relative(ROOT, file.name))
      return files?.length ? files : null
    }
    const first = failures(args)
    let passed = first?.length === 0
    let note = ''
    if (first?.length && first.length <= 20) {
      // Tests with time limits fail on a busy machine.
      console.log(`\nOnce more without the rest: ${first.join(' ')}`)
      const again = failures(['--maxWorkers=2', ...first])
      passed = again?.length === 0
      const load = `load ${os.loadavg()[0].toFixed(0)} on ${os.cpus().length} cores`
      note = passed
        ? `Failed in the full run (${load}) and passed alone, so report both: ${first.join(' ')}`
        : `Failed twice, so not because of the load: ${(again ?? first).join(' ')}`
    }
    // Under Node the Bun-only suites skip themselves. With arguments, Vitest
    // says which files they select, and all but the Bun-only ones are left out.
    let bunArgs = underBun
    if (args.length) {
      const listed = spawnSync(node[0], ['list', ...args, '--filesOnly'], {
        cwd: ROOT,
        env,
        encoding: 'utf8',
      })
      if (listed.status !== 0)
        fail(`${listed.stderr}\nvitest list failed: ${listed.status}`)
      const selected = listed.stdout.split('\n').filter(Boolean)
      const needBun = new Set(underBun)
      bunArgs = selected.some((file) => needBun.has(file)) && [
        ...args,
        ...selected
          .filter((file) => !needBun.has(file))
          .map((file) => `--exclude=${file}`),
      ]
    }
    if (bunArgs) {
      console.log('\nThe suites that need Bun, under Bun:')
      passed =
        vitest([bunIn(kit), '--bun', 'x', 'vitest'], bunArgs) === 0 && passed
    }
    if (note) console.log(`\n${note}`)
    await stop(state.name)
    process.exit(passed ? 0 : 1)
  },

  async status() {
    const running = await find('main')
    if (!running) return console.log('Not running')
    describe(running)
  },

  async down() {
    for (const name of names())
      if (await stop(name)) console.log(`${name}: stopped and removed`)
    if (names().length) fail(`Still there: ${names().map(folder).join(', ')}`)
    console.log('Nothing of this worktree is running.')
  },

  supervise: ([name]) => supervise(name),
}

// Some callers start this with a private one, and a test checks file modes.
process.umask(0o022)

const [command, ...rest] = process.argv.slice(2)
if (!Object.hasOwn(commands, command ?? ''))
  fail('Usage: up | core | media | test | status | down')
await commands[command](rest)
