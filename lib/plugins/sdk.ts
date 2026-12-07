/**
 * The `flare-plugin` module: everything a plugin imports. Inside Flare the
 * sandbox supplies `definePlugin` and `Fail` (`scripts/plugins/host.mjs`);
 * this file is their types and the contract plugin authors write against.
 * The examples in `lib/plugins/examples` are type-checked against it.
 *
 * It only ever grows: a plugin written for one Flare version keeps working on
 * later ones (`requires.flare` names the oldest it needs).
 */
import type { PluginIcon } from './icons'

export type { PluginIcon }

/** What a plugin asks to be allowed to do. An admin approves each one. */
export type PluginPermission =
  /** Rename, tag and move files into folders that aren't shared. */
  | 'files:organize'
  /** Make files private. Plugins can't make a file less private. */
  | 'files:share'
  /** Set a file to expire and be deleted. */
  | 'files:delete'
  /** Refuse an upload with a message (`onUpload` only). */
  | 'uploads:refuse'

/** The upload an `onUpload` check sees. No other detail of it reaches a plugin. */
export interface UploadInfo {
  /** The file's name, extension included: `Screenshot 2026-12-06.png`. */
  name: string
  /** Its MIME type, checked against its contents: `image/png`. */
  type: string
  /** Its size in bytes. */
  size: number
  /** The name of the folder it's going into, or null for none. */
  folder: string | null
  visibility: 'public' | 'private'
  /** Whether the uploader set a password. The password never reaches a plugin. */
  hasPassword: boolean
}

/**
 * A new file a background hook (`onFileReady`) sees, once it's published. No
 * other detail of it reaches a plugin.
 */
export interface FileInfo {
  /** The file's name, extension included. */
  name: string
  /** Its MIME type: `image/png`. */
  type: string
  /** Its size in bytes. */
  size: number
  /** The name of its folder, or null for none. */
  folder: string | null
  visibility: 'public' | 'private'
  /** Whether it has a password. The password never reaches a plugin. */
  hasPassword: boolean
  /**
   * Its share page, when anyone with the link can open it: null for a
   * private or password-protected file.
   */
  url: string | null
  /** A direct link to its bytes, under the same rule as `url`. */
  rawUrl: string | null
}

/**
 * The file someone picked an action on, as they can open it. No other
 * detail of it reaches a plugin.
 */
export interface PickedFile extends Omit<FileInfo, 'url' | 'rawUrl'> {
  /**
   * Its share page, even when it's private: then it opens only for its
   * owner. It never carries a password.
   */
  url: string
  /**
   * A direct link to its bytes, or null for a file with a password, whose
   * direct link would carry it.
   */
  rawUrl: string | null
}

/** What an action hands back: text to copy, a message to show, or nothing. */
export type ActionResult =
  /** Copied for the person who picked it, who sees "Copied". Up to 10,000 characters. */
  | { copy: string }
  /** Shown to the person who picked it. Up to 120 characters. */
  | { toast: string }

/** What an action gets besides its file. */
export interface ActionContext<S> extends PluginContext<S> {
  run: { id: string; trigger: 'action' }
  /**
   * Sends a request to a host in `network`, over HTTPS, as a background
   * hook does. Flare asks the person first, every time, so an action with
   * hosts only runs once they say yes; a request isn't sent if the file's
   * access or the plugin's settings changed since. A status outside 200 to
   * 299 throws a `FetchError`, which fails the action unless the plugin
   * catches it. At most 5 a run.
   */
  fetch(
    url: string | Secret,
    init?: FetchInit
  ): Promise<{ status: number; ok: boolean }>
}

/** A command a plugin adds to the file menu. */
export interface PluginAction<S> {
  /** The menu item, up to 40 characters: `Copy as Markdown`. */
  title: string
  icon?: PluginIcon
  /**
   * The files it appears on: MIME types (`image/png`, `image/*`) and
   * extensions (`.md`). Every file when left out.
   */
  for?: readonly string[]
  /**
   * Runs when someone picks it on one of their own files. It can't change
   * the file and keeps nothing between runs; it can send requests to the
   * plugin's `network` hosts once the person says yes. Throw `Fail` to tell
   * them why it can't.
   */
  run(
    file: PickedFile,
    ctx: ActionContext<S>
  ): ActionResult | void | Promise<ActionResult | void>
}

/** When a file expires and what happens then. */
export interface Expiry {
  /** How long after the upload: `1h`, `1d`, `1w` or `30d`. */
  after: string
  /** `delete` needs `files:delete`; `private` needs `files:share`. */
  then: 'delete' | 'private'
}

/** What an upload check changes. Leave out what it doesn't. */
export interface UploadChanges {
  /** A new name. It must keep the file's extension. Needs `files:organize`. */
  name?: string
  /** Tags to add, by name; missing tags are created. Needs `files:organize`. */
  tags?: string[]
  /**
   * A folder by name, in the uploader's library, created if missing. A
   * shared folder is never used. Needs `files:organize`.
   */
  folder?: string
  /**
   * An expiry, used only when the upload has none. Needs `files:organize`
   * and the permission for what happens then.
   */
  expires?: Expiry
  /** Make the file private. The only value plugins can set. Needs `files:share`. */
  visibility?: 'private'
}

/**
 * What a background hook can change on its file with `ctx.file.update`:
 * anything an upload check can, but its name.
 */
export type FileChange = Omit<UploadChanges, 'name'>

/** What `onUpload` returns: changes, a refusal, or nothing. */
export interface UploadResult extends UploadChanges {
  /**
   * Refuse the upload. A string is shown to the uploader; `true` refuses
   * with Flare's own message. Needs `uploads:refuse`.
   */
  refuse?: string | true
}

/** One field of a plugin's settings form. */
export type SettingField =
  | (SettingBase & {
      type: 'text'
      default?: string
      placeholder?: string
    })
  | (SettingBase & {
      type: 'number'
      default?: number
      min?: number
      max?: number
    })
  | (SettingBase & { type: 'boolean'; default?: boolean })
  | (SettingBase & {
      type: 'select'
      options: readonly string[]
      default?: string
    })
  | (SettingBase & { type: 'list'; default?: readonly string[] })
  | (SettingBase & { type: 'folder'; default?: string })
  /**
   * A URL with a secret in it, such as a webhook. The plugin gets a handle it
   * can pass to `fetch` as the whole URL and nothing else; logging it prints
   * `[secret name]`. Its host must be in `network`.
   */
  | (SettingBase & { type: 'secret' })

interface SettingBase {
  /** The form label. */
  label: string
  /** A line under the field. */
  help?: string
  /** The plugin can't be turned on until it's filled in. */
  required?: boolean
}

/** A secret setting: pass it to `fetch` as the URL. Its value never reaches the plugin. */
export interface Secret {
  readonly __secret: unique symbol
}

type SettingValue<F> = F extends { type: 'number' }
  ? number
  : F extends { type: 'secret' }
    ? Secret
    : F extends { type: 'boolean' }
      ? boolean
      : F extends { type: 'list' }
        ? string[]
        : F extends { type: 'select'; options: readonly (infer O)[] }
          ? O
          : string

/** The values a plugin gets for its settings. Unfilled ones without a default are undefined. */
export type SettingValues<S> = {
  [K in keyof S]: S[K] extends { required: true } | { default: unknown }
    ? SettingValue<S[K]>
    : SettingValue<S[K]> | undefined
}

/** What every run gets besides its input. */
export interface PluginContext<S> {
  /** The plugin's settings, as an admin filled them in. */
  settings: SettingValues<S>
  /** Write to the run's log, shown to the person it ran for. `console.log` is the same. */
  log(...values: unknown[]): void
  run: {
    /**
     * Unique to this run, and the same on each retry of a background run:
     * send it as an idempotency key.
     */
    id: string
    /** What started it: `upload`, `fileReady` or `action`. */
    trigger: 'upload' | 'fileReady' | 'action'
  }
  /**
   * The Flare it runs on: its address (`https://files.example.com`) and
   * version. In a test, the address is `https://flare.example`.
   */
  instance: { url: string; version: string }
}

/** A request `fetch` sends. */
export interface FetchInit {
  /** `GET` unless given. */
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /**
   * Application headers, such as `Content-Type` or `X-Title`. Flare sets
   * `Host`, `Content-Length` and the other transport headers itself.
   */
  headers?: Record<string, string>
  /** A value sent as JSON, with `Content-Type: application/json`. */
  json?: unknown
  /** A body sent as it is. Use `json` or `body`, not both. */
  body?: string
}

/** What a background hook (`onFileReady`) gets besides its file. */
export interface FileReadyContext<S> extends PluginContext<S> {
  /**
   * Sends a request to a host in `network`, over HTTPS. Redirects aren't
   * followed. Answers with the status only; a status outside 200 to 299
   * throws a `FetchError`, which ends the run as retried (408, 429, 5xx) or
   * failed (any other) unless the plugin catches it. At most 20 a run.
   */
  fetch(
    url: string | Secret,
    init?: FetchInit
  ): Promise<{ status: number; ok: boolean }>
  /**
   * The plugin's own data for the person it runs for, kept between runs: up
   * to 1 MB each. Cleared when an update lets the plugin send to a new host.
   */
  store: {
    get<T = unknown>(key: string): Promise<T | undefined>
    set(key: string, value: unknown): Promise<void>
    delete(key: string): Promise<void>
  }
  /** The file this run is for. */
  file: {
    /**
     * Changes the file, as far as the plugin's permissions and its owner's
     * role allow; a change they don't is left out and noted in Activity.
     */
    update(change: FileChange): Promise<void>
  }
}

/** A sample file for a test case. */
export interface SampleFile {
  name: string
  type: string
  size?: number
  folder?: string | null
  visibility?: 'public' | 'private'
  hasPassword?: boolean
}

/** Settings for a test case, over the defaults. A secret is given as its URL. */
type TestSettings<S> = Partial<{
  [K in keyof S]: S[K] extends { type: 'secret' } ? string : SettingValue<S[K]>
}>

/** A sample upload for `onUpload` and what the plugin should do with it. */
export interface UploadTest<S = Record<string, SettingField>> {
  /** Shown in results; defaults to the upload's name. */
  name?: string
  upload: SampleFile
  settings?: TestSettings<S>
  /** `null`: no change and no refusal. */
  expect: null | { changes?: UploadChanges; refuse?: string | true }
}

/** A sample new file for `onFileReady` and what the plugin should do with it. */
export interface FileReadyTest<S = Record<string, SettingField>> {
  /** Shown in results; defaults to the file's name. */
  name?: string
  file: SampleFile
  /**
   * In this case, a secret setting without a value here stands for a URL on
   * the first host in `network`.
   */
  settings?: TestSettings<S>
  /** The status each host answers in this case: `{ 'discord.com': 429 }`. 200 otherwise. */
  respond?: Record<string, number>
  /**
   * `null`: sends nothing, changes nothing and ends as done. `outcome` is
   * how the run ends: `done`, `retry` or `failed`.
   */
  expect: null | {
    requests?: Array<{ method?: FetchInit['method']; host: string }>
    changes?: FileChange
    outcome?: 'done' | 'retry' | 'failed'
  }
}

/** A sample file someone picks an action on, and what the action should do. */
export interface ActionTest<S = Record<string, SettingField>> {
  /** Shown in results; defaults to the file's name. */
  name?: string
  /** The action's name in `actions`. */
  action: string
  /**
   * The file. Its links are made up, on `https://flare.example`:
   * `https://flare.example/test/<name>` and the same with `/raw`.
   */
  file: SampleFile
  settings?: TestSettings<S>
  /**
   * `null`: hands back nothing and ends as done. `outcome` is how it ends:
   * `done` or `failed`.
   */
  expect: null | { result?: ActionResult; outcome?: 'done' | 'failed' }
}

export type PluginTest<S = Record<string, SettingField>> =
  UploadTest<S> | FileReadyTest<S> | ActionTest<S>

/** A plugin. Everything but the functions must be written as literal values. */
export interface Plugin<S extends Record<string, SettingField>> {
  /** Shown everywhere the plugin is. Up to 60 characters. */
  name: string
  /** Semantic version, `1.0.0`. */
  version: string
  /** Lowercase letters, numbers and dashes. Defaults to the name's. */
  id?: string
  description?: string
  author?: string
  /** An https link, shown as a link only. */
  homepage?: string
  icon?: PluginIcon
  /** The oldest Flare it works with: `{ flare: '3.2' }`. */
  requires?: { flare: string }
  permissions?: readonly PluginPermission[]
  /** Hosts `fetch` may send to, exactly: `['discord.com']`. */
  network?: readonly string[]
  settings?: S
  /**
   * Runs before each upload is saved, after its type is checked. Return
   * changes, a refusal, or nothing. It has no network and keeps nothing
   * between runs.
   */
  onUpload?(
    upload: UploadInfo,
    ctx: PluginContext<S>
  ): UploadResult | void | Promise<UploadResult | void>
  /**
   * Runs in the background after each new file is published. It can `fetch`,
   * keep data in `store` and change the file with `file.update`. Retried
   * when it throws, up to 5 tries; throw `Fail` to stop.
   */
  onFileReady?(file: FileInfo, ctx: FileReadyContext<S>): void | Promise<void>
  /**
   * Commands in the file menu, by name: up to 5. Each appears on its
   * owner's own files that match its `for`.
   */
  actions?: Record<string, PluginAction<NoInfer<S>>>
  tests?: readonly PluginTest<NoInfer<S>>[]
}

/** Declares a plugin. Export what it returns as the default export. */
export declare function definePlugin<
  const S extends Record<string, SettingField> = Record<never, SettingField>,
>(plugin: Plugin<S>): Plugin<S>

/** Throw to end a run as failed, with this message. It isn't retried. */
export declare class Fail extends Error {
  constructor(message: string)
}

/** What `fetch` throws for a status outside 200 to 299. */
export declare class FetchError extends Error {
  readonly status: number
}
