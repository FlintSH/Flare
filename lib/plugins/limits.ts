/**
 * Every limit on plugins, in one place. They are documented in the handbook
 * (`admin/plugins.md`) and are not settings: changing one changes what every
 * plugin author can count on.
 */

const KiB = 1024
const MiB = 1024 * KiB

/** Each run's interpreter. */
export const SANDBOX = {
  /** QuickJS's own heap limit. */
  memoryBytes: 32 * MiB,
  stackBytes: 1 * MiB,
  /**
   * The WebAssembly memory under it, which can't grow past this, so a run
   * that allocates without end fails with "out of memory" however it
   * allocates. QuickJS's limit alone doesn't hold for large strings.
   */
  wasmInitialBytes: 16 * MiB,
  wasmMaximumBytes: 48 * MiB,
  /** What a run may log: lines past either limit are dropped. */
  logLines: 200,
  logBytes: 64 * 1024,
  /** A hook's return value, as JSON. */
  resultBytes: 64 * 1024,
} as const

/** Upload checks (`onUpload`). */
export const UPLOAD_CHECKS = {
  /** Wall time for all of one file's checks, waiting for a free slot included. */
  fileMs: 10_000,
  /** Interpreter time for one check. */
  cpuMs: 1_000,
  /** Checks that run at once. */
  slots: 3,
  /** Checks that may wait for a slot; more are skipped as busy. */
  waiting: 32,
  /**
   * Wall time for every member of one archive together. Members are checked
   * one at a time, so one archive can't fill the line.
   */
  archiveMs: 30_000,
} as const

/** Dry runs: Run tests, Try it. */
export const DRY_RUNS = {
  cpuMs: 2_000,
  /** One case's wall time; nothing it calls waits on anything real. */
  wallMs: 5_000,
  slots: 1,
  /** Dry runs that may wait; more are answered 429. */
  waiting: 8,
  /** Test cases in one run of a plugin's tests, and their wall time together. */
  cases: 50,
  totalMs: 10_000,
} as const

/** Drafts waiting for review that one person, or their agents, may keep. */
export const DRAFTS = { perAuthor: 20 } as const

/** A plugin's source, as installed. */
export const SOURCE_BYTES = 1 * MiB

/** Finished runs kept for Activity: whichever limit is reached first. */
export const ACTIVITY = { days: 14, runs: 500 } as const

/** Failures in a row before a part of a plugin is reported failing. */
export const FAILURE_STREAK = 10

/** Background hooks (`onFileReady`). */
export const BACKGROUND = {
  wallMs: 60_000,
  cpuMs: 5_000,
  /**
   * The background host's slots in each Flare process, shared with actions,
   * which always keep one: background runs use at most 2 at once. The queue
   * in the database is the only waiting room.
   */
  slots: 3,
  /** Tries before a run has failed, and the wait before each retry. */
  attempts: 5,
  retryDelaysMs: [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000],
  /** The longest a `Retry-After` from a 429 is honoured for. */
  maxRetryAfterMs: 2 * 60 * 60_000,
  /** How long a worker holds a run; past it, another may take it over. */
  leaseMs: 90_000,
  /** Runs waiting or held: for each plugin, for everything, for each person. */
  pending: { plugin: 1_000, total: 10_000, person: 200 },
  /** Held runs older than this are dropped. */
  heldDays: 7,
  /** Host calls in one run. */
  requests: 20,
  updates: 10,
  storeWrites: 100,
} as const

/**
 * Actions: commands in the file menu. They run in the background host,
 * where one slot is always left for them, so a backlog of background runs
 * can't block the menu. One that finds no free slot is answered at once.
 */
export const ACTIONS = {
  wallMs: 30_000,
  cpuMs: 2_000,
  /** Background-host slots background runs leave free for actions. */
  kept: 1,
  /** Actions one plugin can add. */
  perPlugin: 5,
  /** What an action can hand back: text to copy, and a message. */
  copyLength: 10_000,
  toastLength: 120,
  /** Actions one person can run in a minute. */
  perMinute: 30,
  /** Requests one action run can send, to its plugin's `network` hosts. */
  requests: 5,
  /** How long a yes to an action that sends requests holds. */
  confirmMs: 120_000,
} as const

/**
 * Someone who suggests plugins without managing them. Suggest a plugin
 * checks the code after each pause in typing, and sends it on Send for
 * review; each costs a point for every `pointBytes` of source, or part,
 * from a budget per account each minute, since reading a source takes the
 * server's time.
 */
export const SUGGESTIONS = {
  /** The largest suggestion. */
  sourceBytes: 256 * KiB,
  pointBytes: 16 * KiB,
  /** 120 checks of a plugin up to 16 KB. */
  checkPoints: 120,
  /** 20 sends of a plugin up to 16 KB. */
  sendPoints: 20,
} as const

/** What a background hook keeps for each person (`ctx.store`). */
export const STORE = {
  bytes: 1 * MiB,
  keyLength: 200,
} as const

/** A plugin installed or updated from a link. */
export const SOURCE_LINK = {
  timeoutMs: 15_000,
  /** The same as the largest plugin Flare reads. */
  bytes: 1 * MiB,
  /** Hops after the link itself, each checked like the link. */
  redirects: 3,
} as const

/** `ctx.fetch`. */
export const FETCH = {
  timeoutMs: 15_000,
  /** The most of an answer read; its body is never kept or handed back. */
  responseBytes: 1 * MiB,
  bodyBytes: 256 * 1024,
  headers: 50,
  headerBytes: 8 * 1024,
} as const
