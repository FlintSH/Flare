/**
 * Runs Flare plugins in QuickJS, compiled to WebAssembly. `lib/plugins/host.ts`
 * forks one of these for each kind of work (upload checks, background runs,
 * dry runs) with an empty environment and Node's permission model: it can
 * read only this script and the QuickJS packages, and it can't start
 * processes or workers or load addons.
 *
 * Every run gets a WebAssembly instance of its own whose memory can't grow
 * past a fixed size, so a plugin that allocates without end stops with "out
 * of memory" instead of growing this process. A run's instance is dropped
 * when the run ends, never disposed: QuickJS asserts when a runtime that
 * still holds objects is freed after an error, which would end the process.
 *
 * Plugin code can't reach anything here directly. It sees `ctx`, built by
 * the boot script below, whose calls arrive as messages to the server
 * (`call`), which checks each against what the plugin was granted. Dry runs
 * answer those calls here instead, with nothing behind them.
 *
 * Messages in: `{ type: 'run', id, ... }`, `{ type: 'reply', id, call, ... }`,
 * `{ type: 'cancel', id }`. Out: `{ ready }`, `{ type: 'call', id, call, name,
 * args }`, `{ type: 'done', id, outcome }`.
 */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const paths = JSON.parse(process.argv[2] ?? '{}')
const core = await import(pathToFileURL(paths.core).href)
const imported = await import(pathToFileURL(paths.variant).href)
const variant = imported.default?.default ?? imported.default ?? imported
const wasmModule = await WebAssembly.compile(readFileSync(paths.wasm))

const PAGE = 64 * 1024
const MAX_CALLS_IN_FLIGHT = 4

/** The `flare-plugin` module, as plugins import it. */
const SDK = `
const sdk = globalThis[Symbol.for('flare.sdk')]
export const Fail = sdk.Fail
export const FetchError = sdk.FetchError
export function definePlugin(plugin) { return plugin }
`

/**
 * Evaluated before the plugin. It keeps the bridge to the host in a closure
 * and returns the functions the host calls, so nothing the plugin does to
 * globals changes how its input is read or its answer is written. That is a
 * convenience, not a boundary: whatever comes back is checked by the server.
 */
const BOOT = `(() => {
  const call = globalThis.__flareCall
  const write = globalThis.__flareLog
  delete globalThis.__flareCall
  delete globalThis.__flareLog
  const parse = JSON.parse
  const stringify = JSON.stringify
  const isArray = Array.isArray
  const keys = Object.keys
  const freeze = Object.freeze
  const secrets = new WeakMap()

  class Fail extends Error {
    constructor(message) { super(message); this.name = 'Fail' }
  }
  class FetchError extends Error {
    constructor(status, host) {
      super('Request to ' + host + ' failed with status ' + status)
      this.name = 'FetchError'
      this.status = status
    }
  }
  globalThis[Symbol.for('flare.sdk')] = freeze({ Fail, FetchError })

  function secret(key, label) {
    const handle = freeze({
      toString() { return '[secret ' + label + ']' },
      toJSON() { return '[secret ' + label + ']' },
    })
    secrets.set(handle, key)
    return handle
  }

  function show(value) {
    if (typeof value === 'string') return value
    if (value instanceof Error) return value.name + ': ' + value.message
    if (secrets.has(value)) return String(value)
    try {
      const text = stringify(value, (_key, item) =>
        typeof item === 'bigint' ? String(item) : item)
      return text === undefined ? String(value) : text
    } catch {
      return String(value)
    }
  }
  function log(...values) {
    let line = ''
    for (let index = 0; index < values.length; index++)
      line += (index ? ' ' : '') + show(values[index])
    write(line)
  }
  const logger = freeze({ log, info: log, warn: log, error: log, debug: log })
  globalThis.console = logger

  async function host(name, args) {
    const answer = parse(await call(name, stringify(args)))
    if (answer.error) {
      if (answer.error.status !== undefined)
        throw new FetchError(answer.error.status, answer.error.host)
      const error = new Error(answer.error.message)
      if (answer.error.name) error.name = answer.error.name
      throw error
    }
    return answer.value
  }

  function context(json) {
    const input = parse(json)
    const settings = {}
    for (const key of keys(input.settings)) {
      const value = input.settings[key]
      settings[key] =
        value && typeof value === 'object' && value.secret === true
          ? secret(key, value.label)
          : value
    }
    function target(url) {
      if (secrets.has(url)) return { secret: secrets.get(url) }
      if (typeof url !== 'string')
        throw new TypeError('fetch needs a URL string or a secret setting')
      return { url }
    }
    function plain(value, where) {
      // A secret can only be the whole URL; anywhere else it would leave
      // the destination it was saved for.
      // The holder's own value, before a handle's toJSON turns it into text.
      return parse(stringify(value === undefined ? null : value, function (key, item) {
        if (secrets.has(this[key]))
          throw new TypeError('A secret setting can only be the whole URL of fetch, not part of ' + where)
        return item
      }))
    }
    return freeze({
      settings: freeze(settings),
      run: freeze(input.run),
      instance: freeze(input.instance),
      log,
      async fetch(url, init) {
        const request = init === undefined ? {} : init
        return host('fetch', {
          target: target(url),
          method: request.method,
          headers: plain(request.headers, 'its headers'),
          json: request.json === undefined ? undefined : plain(request.json, 'its body'),
          body: request.body === undefined ? undefined : plain(request.body, 'its body'),
        })
      },
      store: freeze({
        get: (key) => host('store.get', { key }),
        set: (key, value) => host('store.set', { key, value: plain(value, 'a stored value') }),
        delete: (key) => host('store.delete', { key }),
      }),
      file: freeze({
        async update(change) {
          await host('file.update', plain(change, 'a file change'))
        },
      }),
    })
  }

  function result(value) {
    if (value === undefined || value === null) return 'null'
    const text = stringify(value, function (key, item) {
      if (secrets.has(this[key]))
        throw new TypeError('A plugin can\\'t return a secret setting')
      return item
    })
    // A function or symbol has no JSON: the server reads that as nothing.
    return text === undefined ? 'null' : text
  }

  async function run(plugin, kind, name, inputJson, contextJson) {
    if (!plugin || typeof plugin !== 'object')
      throw new TypeError('The plugin must export default definePlugin({ ... })')
    const action = kind === 'action' && plugin.actions ? plugin.actions[name] : undefined
    const handler = kind === 'action' ? action && action.run : plugin[name]
    // The answer is a string with a one-letter tag, so nothing the plugin
    // does to JSON or Object.prototype can change which kind it is.
    if (typeof handler !== 'function') return 'm'
    const ctx = context(contextJson)
    const value = await handler.call(kind === 'action' ? action : plugin, parse(inputJson), ctx)
    return 'v' + result(value)
  }
  return run
})()`

const runs = new Map()

function locate(stack) {
  const match = /plugin\.js:(\d+):(\d+)/.exec(String(stack ?? ''))
  return match ? { line: Number(match[1]), column: Number(match[2]) } : {}
}

function describe(error) {
  if (!error || typeof error !== 'object')
    return { name: 'Error', message: String(error) }
  const message = String(error.message ?? '')
  const name = String(error.name ?? 'Error').slice(0, 100)
  // Flare names its own reasons; a plugin can't claim one by throwing it.
  const own = error.fromPlugin ? undefined : error.code
  const code =
    typeof own === 'string'
      ? own
      : name === 'InternalError' && message === 'interrupted'
        ? 'interrupted'
        : name === 'InternalError' && /out of memory/.test(message)
          ? 'memory'
          : name === 'RangeError' && /stack/.test(message)
            ? 'stack'
            : undefined
  return {
    name,
    message: message.slice(0, 2000),
    ...(code && { code }),
    ...(typeof error.status === 'number' && { status: error.status }),
    ...locate(error.stack),
  }
}

class Run {
  constructor(message) {
    this.id = message.id
    this.message = message
    this.limits = message.limits
    this.logs = []
    this.logBytes = 0
    this.logsCut = false
    this.cpu = 0
    this.started = 0
    this.stopped = null
    this.calls = new Map()
    this.queued = []
    this.inFlight = 0
    this.nextCall = 1
    this.wake = null
    this.timer = setTimeout(() => this.stop('wall'), this.limits.wallMs)
  }

  stop(reason) {
    if (this.stopped) return
    this.stopped = reason
    this.wake?.()
  }

  write(line) {
    if (this.logsCut) return
    const bytes = Buffer.byteLength(line)
    if (
      this.logs.length >= this.limits.logLines ||
      this.logBytes + bytes > this.limits.logBytes
    ) {
      this.logsCut = true
      return
    }
    this.logs.push(line)
    this.logBytes += bytes
  }

  /**
   * What the plugin threw, read one field at a time. Reading can run the
   * plugin's own getters, so it happens inside its CPU budget, and a field
   * that can't be read is left out. Nothing it threw is turned into JSON:
   * that would run its code with no limit.
   */
  thrown(vm, handle) {
    const kind = vm.typeof(handle)
    if (kind === 'string')
      return {
        name: 'Error',
        message: vm.getString(handle).slice(0, 2000),
        fromPlugin: true,
      }
    if (kind !== 'object' && kind !== 'function')
      return {
        name: 'Error',
        message: `The plugin threw a ${kind}`,
        fromPlugin: true,
      }
    const read = (key, type) => {
      try {
        return this.timed(() => {
          const value = vm.getProp(handle, key)
          try {
            if (vm.typeof(value) !== type) return undefined
            return type === 'string' ? vm.getString(value) : vm.getNumber(value)
          } finally {
            value.dispose()
          }
        })
      } catch {
        return undefined
      }
    }
    const name = (read('name', 'string') ?? 'Error').slice(0, 100)
    const status = name === 'FetchError' ? read('status', 'number') : undefined
    return {
      name,
      message: (read('message', 'string') ?? '').slice(0, 2000),
      stack: (read('stack', 'string') ?? '').slice(0, 4000),
      fromPlugin: true,
      ...(Number.isInteger(status) &&
        status >= 100 &&
        status <= 599 && { status }),
    }
  }

  /** Time spent inside the interpreter, for its CPU budget. */
  timed(work) {
    this.started = performance.now()
    try {
      return work()
    } finally {
      this.cpu += performance.now() - this.started
      this.started = 0
    }
  }

  overBudget() {
    if (this.stopped) return true
    const now = this.started ? performance.now() - this.started : 0
    if (this.cpu + now > this.limits.cpuMs) {
      this.stopped = 'cpu'
      return true
    }
    return false
  }

  call(vm, nameHandle, argsHandle) {
    const name = vm.getString(nameHandle)
    const args = vm.getString(argsHandle)
    const deferred = vm.newPromise()
    const id = this.nextCall++
    this.calls.set(id, deferred)
    const send = () => {
      this.inFlight++
      if (this.message.mode === 'dry') {
        queueMicrotask(() =>
          this.settle(id, fake(this, name, JSON.parse(args)))
        )
        return
      }
      process.send({ type: 'call', id: this.id, call: id, name, args })
    }
    // More calls than this wait inside the sandbox until one returns.
    if (this.inFlight < MAX_CALLS_IN_FLIGHT) send()
    else this.queued.push(send)
    return deferred.handle
  }

  settle(callId, answer) {
    const deferred = this.calls.get(callId)
    if (!deferred) return
    this.calls.delete(callId)
    this.inFlight--
    this.queued.shift()?.()
    if (!this.vm) return
    const text = this.vm.newString(JSON.stringify(answer))
    deferred.resolve(text)
    text.dispose()
    deferred.dispose()
    this.wake?.()
  }

  async execute(QuickJS) {
    const rt = QuickJS.newRuntime()
    rt.setMemoryLimit(this.limits.memoryBytes)
    rt.setMaxStackSize(this.limits.stackBytes)
    rt.setInterruptHandler(() => this.overBudget())
    rt.setModuleLoader((name) =>
      name === 'flare-plugin'
        ? SDK
        : {
            error: new Error(
              `Plugins can only import flare-plugin, not ${name}`
            ),
          }
    )
    const vm = rt.newContext()
    this.vm = vm
    const callFn = vm.newFunction('call', (name, args) =>
      this.call(vm, name, args)
    )
    const logFn = vm.newFunction('log', (line) =>
      this.write(vm.getString(line))
    )
    vm.setProp(vm.global, '__flareCall', callFn)
    vm.setProp(vm.global, '__flareLog', logFn)
    callFn.dispose()
    logFn.dispose()

    const boot = vm.unwrapResult(vm.evalCode(BOOT, 'flare-boot.js'))
    const evaluated = this.timed(() =>
      vm.evalCode(this.message.code, 'plugin.js', { type: 'module' })
    )
    if (evaluated.error) throw this.thrown(vm, evaluated.error)
    let exports = evaluated.value
    const loading = vm.getPromiseState(exports)
    if (loading.type !== 'fulfilled' || !loading.notAPromise) {
      const settled = await this.settle_(vm, rt, exports)
      exports = settled
    }
    const plugin = vm.getProp(exports, 'default')
    const args = [
      plugin,
      vm.newString(this.message.kind),
      vm.newString(this.message.name),
      vm.newString(JSON.stringify(this.message.input ?? null)),
      vm.newString(JSON.stringify(this.message.context)),
    ]
    const started = this.timed(() =>
      vm.callFunction(boot, vm.undefined, ...args)
    )
    if (started.error) throw this.thrown(vm, started.error)
    const answer = vm.getString(await this.settle_(vm, rt, started.value))
    if (answer.length > this.limits.resultBytes + 1)
      throw {
        name: 'Error',
        code: 'result',
        message: 'The plugin returned too much',
      }
    return answer === 'm' ? { missing: true } : { value: answer.slice(1) }
  }

  /** Runs the interpreter's jobs until the promise settles, between host replies. */
  async settle_(vm, rt, promise) {
    for (;;) {
      if (this.stopped) throw { name: 'InternalError', message: 'interrupted' }
      const state = vm.getPromiseState(promise)
      if (state.type === 'fulfilled') return state.value
      if (state.type === 'rejected') throw this.thrown(vm, state.error)
      if (rt.hasPendingJob()) {
        const pumped = this.timed(() => rt.executePendingJobs())
        if (pumped.error) throw this.thrown(vm, pumped.error)
        continue
      }
      if (this.inFlight === 0 && this.queued.length === 0)
        throw {
          name: 'Error',
          code: 'stalled',
          message: 'The plugin waited for something that never finishes',
        }
      await new Promise((resolve) => {
        this.wake = resolve
      })
      this.wake = null
    }
  }

  finish(outcome) {
    clearTimeout(this.timer)
    runs.delete(this.id)
    this.vm = null
    process.send({
      type: 'done',
      id: this.id,
      outcome: {
        ...outcome,
        logs: this.logs,
        logsCut: this.logsCut,
        cpuMs: Math.round(this.cpu),
        ...(this.message.mode === 'dry' && { simulated: this.simulated ?? {} }),
      },
    })
  }
}

/**
 * What a dry run's calls get: nothing is sent and nothing is kept. A request
 * answers the status its test names for that host, 200 otherwise.
 */
function fake(run, name, args) {
  const simulated = (run.simulated ??= { requests: [], updates: [], store: {} })
  const limits = run.limits
  if (name === 'fetch') {
    if (!run.message.allow?.fetch)
      return { error: { message: 'fetch is not available here' } }
    if (simulated.requests.length >= limits.requests)
      return {
        error: {
          message: `A run can send at most ${limits.requests} requests`,
        },
      }
    let host
    try {
      const url = args.target.secret
        ? run.message.secretUrls?.[args.target.secret]
        : args.target.url
      host = new URL(url).hostname
    } catch {
      return { error: { message: 'fetch needs an https:// URL' } }
    }
    const status = Number(run.message.respond?.[host] ?? 200)
    simulated.requests.push({
      method: String(args.method ?? 'GET').toUpperCase(),
      host,
      status,
      ...(args.json !== undefined && { json: args.json }),
      ...(args.body !== undefined && { body: args.body }),
    })
    if (status < 200 || status > 299) return { error: { status, host } }
    return { value: { status, ok: true } }
  }
  if (name === 'file.update') {
    if (!run.message.allow?.update)
      return { error: { message: 'file.update is not available here' } }
    simulated.updates.push(args)
    return { value: null }
  }
  if (name.startsWith('store.')) {
    if (!run.message.allow?.store)
      return { error: { message: 'store is not available here' } }
    if (name === 'store.get')
      return { value: simulated.store[args.key] ?? null }
    if (name === 'store.set') simulated.store[args.key] = args.value
    else delete simulated.store[args.key]
    return { value: null }
  }
  return { error: { message: `Unknown call ${name}` } }
}

async function start(message) {
  const run = new Run(message)
  runs.set(run.id, run)
  try {
    const memory = new WebAssembly.Memory({
      initial: Math.ceil(message.limits.wasmInitialBytes / PAGE),
      maximum: Math.ceil(message.limits.wasmMaximumBytes / PAGE),
    })
    const QuickJS = await core.newQuickJSWASMModuleFromVariant(
      core.newVariant(variant, { wasmModule, wasmMemory: memory })
    )
    const answer = await run.execute(QuickJS)
    run.finish(
      answer.missing
        ? { status: 'missing' }
        : { status: 'ok', value: answer.value }
    )
  } catch (error) {
    const described = describe(error)
    if (run.stopped === 'wall') described.code = 'wall'
    else if (run.stopped === 'cpu') described.code = 'cpu'
    run.finish({ status: 'error', error: described })
  }
}

process.on('message', (message) => {
  if (message?.type === 'run') void start(message)
  else if (message?.type === 'reply')
    runs.get(message.id)?.settle(message.call, message.answer)
  else if (message?.type === 'cancel') runs.get(message.id)?.stop('wall')
})

// The server going away closes the channel; nothing is left to answer.
process.on('disconnect', () => process.exit(0))
process.send({ ready: true })
