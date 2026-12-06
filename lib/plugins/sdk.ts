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

interface SettingBase {
  /** The form label. */
  label: string
  /** A line under the field. */
  help?: string
  /** The plugin can't be turned on until it's filled in. */
  required?: boolean
}

type SettingValue<F> = F extends { type: 'number' }
  ? number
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
    /** Unique to this run. */
    id: string
    /** What started it: `upload`. */
    trigger: 'upload'
  }
  /** The Flare it runs on: its address (`https://files.example.com`) and version. */
  instance: { url: string; version: string }
}

/** A sample input and what the plugin should do with it. */
export interface PluginTest<S = Record<string, SettingField>> {
  /** Shown in results; defaults to the upload's name. */
  name?: string
  /** A sample upload for `onUpload`. */
  upload: {
    name: string
    type: string
    size?: number
    folder?: string | null
    visibility?: 'public' | 'private'
    hasPassword?: boolean
  }
  /** Settings for this case, over the defaults. */
  settings?: Partial<SettingValues<S>>
  /** `null`: no change and no refusal. */
  expect: null | { changes?: UploadChanges; refuse?: string | true }
}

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
  tests?: readonly PluginTest<NoInfer<S>>[]
}

/** Declares a plugin. Export what it returns as the default export. */
export declare function definePlugin<
  const S extends Record<string, SettingField> = Record<never, SettingField>,
>(plugin: Plugin<S>): Plugin<S>

/** Throw to end a run as failed, with this message. */
export declare class Fail extends Error {
  constructor(message: string)
}
