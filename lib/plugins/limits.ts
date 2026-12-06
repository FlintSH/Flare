/**
 * Every limit on plugins, in one place. They are documented in the handbook
 * (`admin/plugins.md`) and are not settings: changing one changes what every
 * plugin author can count on.
 */

const MiB = 1024 * 1024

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

/** A plugin's source, as installed. */
export const SOURCE_BYTES = 1 * MiB

/** Finished runs kept for Activity: whichever limit is reached first. */
export const ACTIVITY = { days: 14, runs: 500 } as const

/** Failures in a row before a part of a plugin is reported failing. */
export const FAILURE_STREAK = 10
