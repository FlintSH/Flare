/**
 * Reads a plugin without running it. The types are stripped (amaro, the
 * engine behind Node's own type stripping, pinned), the file is parsed
 * (acorn), and the object passed to `definePlugin` is read as data: every
 * field except the functions must be written as a literal value. So
 * installing, reviewing and inspecting a plugin never execute its code, and
 * the review screen can show a plugin that would crash.
 */
import pkg from '@/package.json'
import { parse } from 'acorn'
import { transformSync } from 'amaro'
import { z } from 'zod'

import { PLUGIN_ICONS } from './icons'
import { ACTIONS, DRY_RUNS, SOURCE_BYTES } from './limits'
import type { ActionEntry } from './menu'
import { compareVersions, parseVersion } from './version'

export const PLUGIN_PERMISSIONS = [
  'files:organize',
  'files:share',
  'files:delete',
  'uploads:refuse',
] as const
export type PluginPermission = (typeof PLUGIN_PERMISSIONS)[number]

/** Hooks this version of Flare runs. */
export const PLUGIN_HOOKS = ['onUpload', 'onFileReady'] as const
export type PluginHook = (typeof PLUGIN_HOOKS)[number]

/** Hosts a plugin can name in `network`. */
export const NETWORK_HOSTS = 10

export interface PluginProblem {
  message: string
  line?: number
  column?: number
}

const text = (max: number) => z.string().trim().min(1).max(max)

const settingBase = {
  label: text(80),
  help: text(300).optional(),
  required: z.boolean().optional(),
}

const settingSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('text'),
    ...settingBase,
    default: z.string().max(2000).optional(),
    placeholder: text(120).optional(),
  }),
  z.strictObject({
    type: z.literal('number'),
    ...settingBase,
    default: z.number().optional(),
    min: z.number().optional(),
    max: z.number().optional(),
  }),
  z.strictObject({
    type: z.literal('boolean'),
    ...settingBase,
    default: z.boolean().optional(),
  }),
  z
    .strictObject({
      type: z.literal('select'),
      ...settingBase,
      options: z.array(text(80)).min(1).max(50),
      default: z.string().optional(),
    })
    .refine(
      (field) =>
        field.default === undefined || field.options.includes(field.default),
      { message: 'default must be one of options', path: ['default'] }
    ),
  z.strictObject({
    type: z.literal('list'),
    ...settingBase,
    default: z.array(z.string().max(200)).max(100).optional(),
  }),
  z.strictObject({
    type: z.literal('folder'),
    ...settingBase,
    default: text(80).optional(),
  }),
  // A URL with a secret in it, such as a webhook. It has no default: a
  // value written in the source isn't secret.
  z.strictObject({
    type: z.literal('secret'),
    ...settingBase,
  }),
])
export type SettingField = z.infer<typeof settingSchema>

const SETTING_KEY = /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/
const ACTION_KEY = /^[a-z][a-zA-Z0-9-]{0,39}$/
const ACTION_NAMES =
  'an action’s name starts with a lowercase letter, then up to 39 letters, numbers and dashes'
const PLUGIN_ID = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/

const expirySchema = z.strictObject({
  after: z.string(),
  then: z.enum(['delete', 'private']),
})
const changesSchema = z.strictObject({
  name: z.string().optional(),
  tags: z.array(z.string()).optional(),
  folder: z.string().optional(),
  expires: expirySchema.optional(),
  visibility: z.literal('private').optional(),
})

/**
 * A host name as `network` and a test's `respond` name it: exact, lowercase,
 * with a dot. No wildcards, ports or IP addresses.
 */
const hostSchema = z
  .string()
  .max(253)
  .regex(
    /^(?=.*[a-z])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/,
    'Name each host exactly, like discord.com'
  )

const sampleFile = {
  name: text(255),
  type: text(255),
  size: z.number().int().nonnegative().optional(),
  folder: z.string().nullable().optional(),
  visibility: z.enum(['public', 'private']).optional(),
  hasPassword: z.boolean().optional(),
}

const uploadTestSchema = z.strictObject({
  name: text(120).optional(),
  upload: z.strictObject(sampleFile),
  settings: z.record(z.string(), z.unknown()).optional(),
  expect: z
    .strictObject({
      changes: changesSchema.optional(),
      refuse: z.union([z.string(), z.literal(true)]).optional(),
    })
    .nullable(),
})

/** The status each host answers in a case; 200 for any other. */
const respondSchema = z
  .record(hostSchema, z.number().int().min(100).max(599))
  .optional()

/** The requests a case expects, in order. */
const requestsSchema = z
  .array(
    z.strictObject({
      method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).default('GET'),
      host: hostSchema,
    })
  )
  .max(20)
  .optional()

const fileTestSchema = z.strictObject({
  name: text(120).optional(),
  file: z.strictObject(sampleFile),
  settings: z.record(z.string(), z.unknown()).optional(),
  respond: respondSchema,
  expect: z
    .strictObject({
      requests: requestsSchema,
      changes: changesSchema.omit({ name: true }).optional(),
      outcome: z.enum(['done', 'retry', 'failed']).optional(),
    })
    .nullable(),
})

const actionTestSchema = z.strictObject({
  name: text(120).optional(),
  /** The action's name in `actions`. */
  action: z.string().regex(ACTION_KEY, 'action names one of actions'),
  file: z.strictObject(sampleFile),
  settings: z.record(z.string(), z.unknown()).optional(),
  respond: respondSchema,
  expect: z
    .strictObject({
      requests: requestsSchema,
      result: z
        .union([
          z.strictObject({ copy: z.string() }),
          z.strictObject({ toast: z.string() }),
        ])
        .optional(),
      outcome: z.enum(['done', 'failed']).optional(),
    })
    .nullable(),
})

export type UploadTestCase = z.infer<typeof uploadTestSchema>
export type FileTestCase = z.infer<typeof fileTestSchema>
export type ActionTestCase = z.infer<typeof actionTestSchema>
export type PluginTestCase = UploadTestCase | FileTestCase | ActionTestCase

/**
 * A case for `onUpload` names an `upload`, one for an action its `action`,
 * one for `onFileReady` a `file`. Each is read by its own schema, so a
 * mistake is reported in its own words rather than as matching none.
 */
const testSchema = z.unknown().transform((value, context): PluginTestCase => {
  const schema =
    value && typeof value === 'object' && 'action' in value
      ? actionTestSchema
      : value && typeof value === 'object' && 'file' in value
        ? fileTestSchema
        : uploadTestSchema
  const parsed = schema.safeParse(value)
  if (parsed.success) return parsed.data
  for (const issue of parsed.error.issues)
    context.addIssue({
      code: 'custom',
      path: issue.path,
      message:
        issue.code === 'unrecognized_keys'
          ? `unknown field ${issue.keys.join(', ')}`
          : issue.message,
    })
  return z.NEVER
})

/** Whether a test case is for `onFileReady`. */
export function isFileCase(test: PluginTestCase): test is FileTestCase {
  return 'file' in test && !('action' in test)
}

/** Whether a test case is for an action. */
export function isActionCase(test: PluginTestCase): test is ActionTestCase {
  return 'action' in test
}

/** A file type or extension in an action's `for`. */
const filePattern = z
  .string()
  .max(100)
  .regex(
    /^(?:[a-z]+\/(?:\*|[a-z0-9][a-z0-9.+-]*)|\.[a-z0-9]{1,15})$/i,
    'for lists file types like image/* or application/pdf, or extensions like .md'
  )
  .transform((pattern) => pattern.toLowerCase())

const actionSchema = z.strictObject({
  title: text(40),
  icon: z.enum(PLUGIN_ICONS).optional(),
  for: z.array(filePattern).min(1).max(20).optional(),
  /** Read as `true`: the function itself is never read. */
  run: z.literal(true),
})

const manifestSchema = z
  .strictObject({
    name: text(60),
    version: z.string().refine((value) => parseVersion(value) !== null, {
      message: 'version must look like 1.0.0',
    }),
    id: z
      .string()
      .regex(PLUGIN_ID, 'id uses lowercase letters, numbers and dashes')
      .optional(),
    description: text(300).optional(),
    author: text(80).optional(),
    homepage: z
      .url({ protocol: /^https$/, message: 'homepage must be an https link' })
      .max(500)
      .optional(),
    icon: z.enum(PLUGIN_ICONS).optional(),
    requires: z
      .strictObject({
        flare: z
          .string()
          .regex(/^\d+(\.\d+){0,2}$/, 'requires.flare looks like 3.2'),
      })
      .optional(),
    permissions: z
      .array(z.enum(PLUGIN_PERMISSIONS))
      .refine((list) => new Set(list).size === list.length, {
        message: 'permissions lists a permission twice',
      })
      .optional(),
    settings: z
      .record(
        z.string().regex(SETTING_KEY, 'Setting names are letters and numbers'),
        settingSchema
      )
      .refine((fields) => Object.keys(fields).length <= 20, {
        message: 'A plugin has at most 20 settings',
      })
      .optional(),
    network: z
      .array(hostSchema)
      .max(NETWORK_HOSTS, `network names at most ${NETWORK_HOSTS} hosts`)
      .refine((list) => new Set(list).size === list.length, {
        message: 'network lists a host twice',
      })
      .optional(),
    onUpload: z.literal(true).optional(),
    onFileReady: z.literal(true).optional(),
    actions: z
      .record(z.string().regex(ACTION_KEY, ACTION_NAMES), actionSchema)
      .refine((actions) => Object.keys(actions).length <= ACTIONS.perPlugin, {
        message: `A plugin has at most ${ACTIONS.perPlugin} actions`,
      })
      .optional(),
    tests: z.array(testSchema).max(DRY_RUNS.cases).optional(),
  })
  .refine(
    (manifest) =>
      PLUGIN_HOOKS.some((hook) => manifest[hook]) ||
      Object.keys(manifest.actions ?? {}).length > 0,
    { message: 'A plugin needs onUpload, onFileReady or actions' }
  )
  .superRefine((manifest, context) => {
    for (const [index, test] of (manifest.tests ?? []).entries()) {
      if (isActionCase(test)) {
        if (!manifest.actions || !Object.hasOwn(manifest.actions, test.action))
          context.addIssue({
            code: 'custom',
            path: ['tests', index],
            message: `tests: no action is named ${test.action}`,
          })
        continue
      }
      const hook = isFileCase(test) ? 'onFileReady' : 'onUpload'
      if (!manifest[hook])
        context.addIssue({
          code: 'custom',
          path: ['tests', index],
          message: `tests: a case with ${isFileCase(test) ? 'file' : 'upload'} needs ${hook}`,
        })
    }
    const secrets = Object.entries(manifest.settings ?? {}).filter(
      ([, field]) => field.type === 'secret'
    )
    if (secrets.length && !manifest.network?.length)
      context.addIssue({
        code: 'custom',
        path: ['settings', secrets[0][0]],
        message: `settings.${secrets[0][0]}: a secret is a URL fetch sends to, so name its host in network`,
      })
    if (
      manifest.network?.length &&
      !manifest.onFileReady &&
      !Object.keys(manifest.actions ?? {}).length
    )
      context.addIssue({
        code: 'custom',
        path: ['network'],
        message: 'network: only onFileReady and actions can fetch',
      })
  })

export interface PluginManifest {
  id: string
  name: string
  version: string
  description?: string
  author?: string
  homepage?: string
  icon?: (typeof PLUGIN_ICONS)[number]
  requires?: { flare: string }
  permissions: PluginPermission[]
  /** Hosts `fetch` may send to, exactly as named. */
  network: string[]
  settings: Record<string, SettingField>
  /**
   * The settings' names in the order the author wrote them. A stored
   * manifest is jsonb, which keeps object keys in an order of its own.
   */
  settingOrder: string[]
  hooks: PluginHook[]
  /** Commands in the file menu, in the order written. */
  actions: ActionEntry[]
  tests: PluginTestCase[]
}

/** A manifest as stored, with its settings back in the author's order. */
export function storedManifest(value: unknown): PluginManifest {
  const manifest = value as PluginManifest
  const order = manifest.settingOrder ?? Object.keys(manifest.settings)
  return {
    ...manifest,
    network: manifest.network ?? [],
    actions: manifest.actions ?? [],
    settingOrder: order,
    settings: Object.fromEntries(
      order
        .filter((name) => name in manifest.settings)
        .map((name) => [name, manifest.settings[name]])
    ),
  }
}

export type ReadPlugin =
  | { ok: true; manifest: PluginManifest; code: string }
  | { ok: false; problems: PluginProblem[] }

type Node = {
  type: string
  start: number
  loc?: { start: { line: number; column: number } }
  [key: string]: unknown
}

class Problem extends Error {
  constructor(
    message: string,
    readonly node?: Node
  ) {
    super(message)
  }
}

const at = (node?: Node) =>
  node?.loc
    ? { line: node.loc.start.line, column: node.loc.start.column + 1 }
    : {}

/** The default id: the name's letters and numbers, dashed. */
export function slugify(name: string) {
  return (
    name
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48)
      .replace(/-+$/, '') || 'plugin'
  )
}

function strip(source: string): string {
  try {
    return transformSync(source, { mode: 'strip-only' }).code
  } catch (error) {
    const swc = error as {
      code?: string
      message?: string
      startLine?: number
      startColumn?: number
    }
    const message =
      swc.code === 'UnsupportedSyntax'
        ? `${swc.message}. Write TypeScript that only adds types: use a union of strings for an enum and a plain object for a namespace.`
        : (swc.message ?? 'The file could not be read')
    throw Object.assign(new Problem(message), {
      line: swc.startLine,
      column: swc.startColumn === undefined ? undefined : swc.startColumn + 1,
    })
  }
}

function key(property: Node): string {
  if (property.computed) throw new Problem('Write field names out', property)
  const name = property.key as Node
  if (name.type === 'Identifier') return name.name as string
  if (name.type === 'Literal' && typeof name.value === 'string')
    return name.value
  throw new Problem('Write field names out', property)
}

/** A value written as a literal, or why it isn't one. */
function literal(node: Node, path: string): unknown {
  switch (node.type) {
    case 'Literal':
      if ('regex' in node && node.regex)
        throw new Problem(`${path} can't be a regular expression`, node)
      if (typeof node.value === 'bigint')
        throw new Problem(`${path} can't be a BigInt`, node)
      return node.value
    case 'TemplateLiteral': {
      if ((node.expressions as Node[]).length)
        throw new Problem(`${path} must be written as a literal value`, node)
      return (node.quasis as Array<{ value: { cooked: string } }>)[0].value
        .cooked
    }
    case 'UnaryExpression': {
      const argument = node.argument as Node
      if (
        node.operator === '-' &&
        argument.type === 'Literal' &&
        typeof argument.value === 'number'
      )
        return -argument.value
      break
    }
    case 'ArrayExpression':
      return (node.elements as Array<Node | null>).map((element, index) => {
        if (!element || element.type === 'SpreadElement')
          throw new Problem(
            `${path} must be written as a literal value`,
            element ?? node
          )
        return literal(element, `${path}[${index}]`)
      })
    case 'ObjectExpression': {
      const output: Record<string, unknown> = Object.create(null)
      for (const property of node.properties as Node[]) {
        if (property.type !== 'Property' || property.kind !== 'init')
          throw new Problem(
            `${path} must be written as a literal value`,
            property
          )
        const name = key(property)
        if (property.method || property.shorthand)
          throw new Problem(
            `${path}.${name} must be written as a literal value`,
            property
          )
        output[name] = literal(property.value as Node, `${path}.${name}`)
      }
      return { ...output }
    }
  }
  throw new Problem(`${path} must be written as a literal value`, node)
}

function isFunction(node: Node) {
  return (
    node.type === 'FunctionExpression' ||
    node.type === 'ArrowFunctionExpression'
  )
}

/** Every node, for the checks that apply anywhere in the file. */
function* nodes(node: unknown): Generator<Node> {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) yield* nodes(item)
    return
  }
  const value = node as Node
  if (typeof value.type === 'string') yield value
  for (const [name, child] of Object.entries(value))
    if (name !== 'loc' && child && typeof child === 'object')
      yield* nodes(child)
}

function pluginObject(program: Node): Node {
  let definePlugin: string | undefined
  let exported: Node | undefined
  for (const statement of program.body as Node[]) {
    if (statement.type === 'ImportDeclaration') {
      const from = (statement.source as Node).value
      if (from !== 'flare-plugin')
        throw new Problem(
          `Plugins can only import flare-plugin, not ${String(from)}`,
          statement
        )
      for (const specifier of statement.specifiers as Node[])
        if (
          specifier.type === 'ImportSpecifier' &&
          (specifier.imported as Node).name === 'definePlugin'
        )
          definePlugin = (specifier.local as Node).name as string
    }
    if (statement.type === 'ExportDefaultDeclaration')
      exported = statement.declaration as Node
  }
  for (const node of nodes(program))
    if (node.type === 'ImportExpression')
      throw new Problem('Plugins can only import flare-plugin', node)
  if (!exported)
    throw new Problem(
      'Export the plugin: export default definePlugin({ ... })',
      program
    )
  const call = exported
  if (
    call.type === 'CallExpression' &&
    (call.callee as Node).type === 'Identifier' &&
    (call.callee as Node).name === definePlugin &&
    (call.arguments as Node[]).length === 1 &&
    (call.arguments as Node[])[0].type === 'ObjectExpression'
  )
    return (call.arguments as Node[])[0]
  if (exported.type === 'ObjectExpression') return exported
  throw new Problem(
    'Export the plugin written in place: export default definePlugin({ ... })',
    exported
  )
}

function readObject(object: Node) {
  const fields: Record<string, unknown> = {}
  const places = new Map<string, Node>()
  for (const property of object.properties as Node[]) {
    if (property.type !== 'Property')
      throw new Problem('Write each field out; spreading isn’t read', property)
    const name = key(property)
    places.set(name, property)
    if (name in fields) throw new Problem(`${name} is written twice`, property)
    const value = property.value as Node
    if (name === 'actions') {
      fields.actions = readActions(property)
      continue
    }
    if ((PLUGIN_HOOKS as readonly string[]).includes(name)) {
      if (!property.method && !isFunction(value))
        throw new Problem(`${name} must be a function`, property)
      fields[name] = true
      continue
    }
    if (property.method || isFunction(value))
      throw new Problem(`${name} can't be a function`, property)
    fields[name] = literal(value, name)
  }
  return { fields, places }
}

/**
 * `actions`: an object of actions, each written out with a `run` function
 * and literal values for the rest. The functions are noted, never read.
 */
function readActions(property: Node) {
  const value = property.value as Node
  if (property.method || value.type !== 'ObjectExpression')
    throw new Problem('actions must be an object of actions', property)
  const actions: Record<string, unknown> = Object.create(null)
  for (const entry of value.properties as Node[]) {
    if (entry.type !== 'Property')
      throw new Problem('Write each action out; spreading isn’t read', entry)
    const name = key(entry)
    if (!ACTION_KEY.test(name))
      throw new Problem(`actions.${name}: ${ACTION_NAMES}`, entry)
    if (Object.hasOwn(actions, name))
      throw new Problem(`actions.${name} is written twice`, entry)
    const body = entry.value as Node
    if (entry.method || body.type !== 'ObjectExpression')
      throw new Problem(
        `actions.${name} must be an object with a run function`,
        entry
      )
    const action: Record<string, unknown> = Object.create(null)
    for (const field of body.properties as Node[]) {
      if (field.type !== 'Property')
        throw new Problem('Write each field out; spreading isn’t read', field)
      const fieldName = key(field)
      const path = `actions.${name}.${fieldName}`
      if (Object.hasOwn(action, fieldName))
        throw new Problem(`${path} is written twice`, field)
      if (fieldName === 'run') {
        if (!field.method && !isFunction(field.value as Node))
          throw new Problem(`${path} must be a function`, field)
        action.run = true
        continue
      }
      if (field.method || isFunction(field.value as Node))
        throw new Problem(`${path} can't be a function`, field)
      action[fieldName] = literal(field.value as Node, path)
    }
    if (!action.run)
      throw new Problem(`actions.${name} needs a run function`, entry)
    actions[name] = action
  }
  return actions
}

function problemFromIssue(issue: z.core.$ZodIssue, places: Map<string, Node>) {
  const path = issue.path.map(String)
  const field = path.join('.')
  const message =
    issue.code === 'unrecognized_keys'
      ? `${field ? `${field}: ` : ''}unknown field ${issue.keys.join(', ')}`
      : field && !issue.message.startsWith(path[0])
        ? `${field}: ${issue.message}`
        : issue.message
  return { message, ...at(places.get(path[0] ?? '')) }
}

const flareVersion = pkg.version

/** Reads a plugin's source. Runs none of it. */
export function readPlugin(source: string): ReadPlugin {
  if (Buffer.byteLength(source) > SOURCE_BYTES)
    return {
      ok: false,
      problems: [{ message: 'A plugin can be at most 1 MB' }],
    }
  let code: string
  let read: ReturnType<typeof readObject>
  try {
    code = strip(source)
    const program = parse(code, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      locations: true,
    }) as unknown as Node
    read = readObject(pluginObject(program))
  } catch (error) {
    if (error instanceof SyntaxError) {
      const where = error as SyntaxError & {
        loc?: { line: number; column: number }
      }
      return {
        ok: false,
        problems: [
          {
            message: error.message.replace(/ \(\d+:\d+\)$/, ''),
            ...(where.loc && {
              line: where.loc.line,
              column: where.loc.column + 1,
            }),
          },
        ],
      }
    }
    if (error instanceof Problem) {
      const located = error as Problem & { line?: number; column?: number }
      return {
        ok: false,
        problems: [
          {
            message: error.message,
            ...(located.line !== undefined
              ? { line: located.line, column: located.column }
              : at(error.node)),
          },
        ],
      }
    }
    throw error
  }
  const parsed = manifestSchema.safeParse(read.fields)
  if (!parsed.success)
    return {
      ok: false,
      problems: parsed.error.issues.map((issue) =>
        problemFromIssue(issue, read.places)
      ),
    }
  const data = parsed.data
  if (data.requires && compareVersions(flareVersion, data.requires.flare) < 0)
    return {
      ok: false,
      problems: [
        {
          message: `Needs Flare ${data.requires.flare} or later. This is Flare ${flareVersion}.`,
          ...at(read.places.get('requires')),
        },
      ],
    }
  const settings = data.settings ?? {}
  for (const [name, field] of Object.entries(settings))
    if (
      field.type === 'number' &&
      field.min !== undefined &&
      field.max !== undefined &&
      field.min > field.max
    )
      return {
        ok: false,
        problems: [
          {
            message: `settings.${name}: min is larger than max`,
            ...at(read.places.get('settings')),
          },
        ],
      }
  return {
    ok: true,
    code,
    manifest: {
      id: data.id ?? slugify(data.name),
      name: data.name,
      version: data.version,
      ...(data.description && { description: data.description }),
      ...(data.author && { author: data.author }),
      ...(data.homepage && { homepage: data.homepage }),
      ...(data.icon && { icon: data.icon }),
      ...(data.requires && { requires: data.requires }),
      permissions: data.permissions ?? [],
      network: data.network ?? [],
      settings,
      settingOrder: Object.keys(settings),
      hooks: PLUGIN_HOOKS.filter((hook) => data[hook]),
      actions: Object.entries(data.actions ?? {}).map(([name, action]) => ({
        key: name,
        title: action.title,
        ...(action.icon && { icon: action.icon }),
        for: [...new Set(action.for ?? [])],
      })),
      tests: data.tests ?? [],
    },
  }
}
