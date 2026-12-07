/**
 * The yes an action that sends requests needs. Before it runs, Flare asks
 * the person who picked it, in words Flare writes: the action's title with
 * the file's name, then the websites the plugin was granted and what that
 * means for who can open the file. The browser holds only a random token; the
 * server keeps what the question was made from: the person, the action,
 * the file, a digest of who can open the file, and the plugin's approved
 * source and settings. Running the action spends the token, once, within 2
 * minutes. If anything it was bound to changed, Flare asks again or says
 * the plugin was updated, and during the run each request is checked
 * against it again before it leaves.
 */
import { Prisma } from '@prisma/client'
import { createHash, randomBytes } from 'node:crypto'

import { prisma } from '@/lib/database/prisma'

import { ACTIONS } from './limits'
import { hostList } from './policy'

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

/** The fields of a file that decide who can open it. */
export interface FileAccess {
  id: string
  visibility: string
  password: string | null
  uploadOptions: Prisma.JsonValue
}

/**
 * Who can open a file, as a digest: its visibility, its password (as
 * stored, never shown) and its expiry. It changes when any of them does.
 */
export function accessDigest(file: FileAccess) {
  const options = (
    file.uploadOptions && typeof file.uploadOptions === 'object'
      ? file.uploadOptions
      : {}
  ) as Record<string, unknown>
  return sha256(
    JSON.stringify([
      file.id,
      file.visibility,
      file.password,
      options.expiresAt ?? null,
      options.expiryAction ?? null,
    ])
  )
}

/** A plugin's saved settings, as a digest: a changed webhook needs a new yes. */
export function settingsDigest(settings: Prisma.JsonValue) {
  return sha256(JSON.stringify(settings ?? {}))
}

/** What the person is asked. */
export interface ActionQuestion {
  /** Spent by running the action. */
  token: string
  /** `Post harbour-dawn.png to Discord?` */
  title: string
  /** What it can send where, and what that means for who can open the file. */
  text: string
  /** The action's first word: `Post`. */
  button: string
}

/** What a question was made from, as the server keeps it. */
export interface Binding {
  userId: string
  pluginId: string
  action: string
  fileId: string
  sourceHash: string
  settings: string
  access: string
  visibility: 'public' | 'private'
  hasPassword: boolean
}

/** `Post harbour-dawn.png to Discord?`: the file named after the title's first word. */
function questionTitle(title: string, name: string) {
  const space = title.indexOf(' ')
  return space < 0
    ? `${title} ${name}?`
    : `${title.slice(0, space)} ${name}${title.slice(space)}?`
}

/**
 * The question's button: the title's first word, `Post`. A title that
 * starts with Cancel would put two Cancel buttons side by side, so that one
 * says Send.
 */
export function buttonWord(title: string) {
  const word = title.split(' ')[0]
  return /^cancel$/i.test(word) ? 'Send' : word
}

/** Why Flare asks again: what changed about the file since it last asked. */
export function changedWords(
  before: Pick<Binding, 'visibility' | 'hasPassword'>,
  now: Pick<Binding, 'visibility' | 'hasPassword'>,
  name: string
) {
  if (before.visibility !== now.visibility)
    return `${name} is now ${now.visibility}.`
  if (before.hasPassword !== now.hasPassword)
    return now.hasPassword
      ? `${name} now has a password.`
      : `${name} no longer has a password.`
  return `${name} changed.`
}

/**
 * Asks the person, and keeps what the question was made from until they
 * answer or 2 minutes pass. `changed` leads the question when Flare asks
 * again because the file changed.
 */
export async function askFor(
  binding: Binding,
  words: {
    title: string
    fileName: string
    network: readonly string[]
    changed?: string
  }
): Promise<ActionQuestion> {
  const token = randomBytes(32).toString('base64url')
  const now = Date.now()
  // Old questions nobody answered go as new ones are asked.
  await prisma.pluginConfirmation.deleteMany({
    where: { expiresAt: { lt: new Date(now) } },
  })
  await prisma.pluginConfirmation.create({
    data: {
      id: sha256(token),
      ...binding,
      expiresAt: new Date(now + ACTIONS.confirmMs),
    },
  })
  const open =
    binding.visibility === 'public' && !binding.hasPassword
      ? 'Anyone with the link can open and download it.'
      : 'Sending the link doesn’t change who can open the file.'
  return {
    token,
    title: words.changed
      ? `${words.changed} ${questionTitle(words.title, 'it')}`
      : questionTitle(words.title, words.fileName),
    text: `It can send this file’s details and link to ${hostList(words.network)}. ${open}`,
    button: buttonWord(words.title),
  }
}

/**
 * Spends a token: answers what its question was made from, once, while it
 * holds. A token that is unknown, spent, expired or for something else
 * answers null.
 */
export async function spendConfirmation(
  token: string,
  expected: Pick<Binding, 'userId' | 'pluginId' | 'action' | 'fileId'>
): Promise<Binding | null> {
  let row
  try {
    row = await prisma.pluginConfirmation.delete({
      where: { id: sha256(token) },
    })
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2025'
    )
      return null
    throw error
  }
  if (
    row.expiresAt.getTime() <= Date.now() ||
    row.userId !== expected.userId ||
    row.pluginId !== expected.pluginId ||
    row.action !== expected.action ||
    row.fileId !== expected.fileId
  )
    return null
  return {
    userId: row.userId,
    pluginId: row.pluginId,
    action: row.action,
    fileId: row.fileId,
    sourceHash: row.sourceHash,
    settings: row.settings,
    access: row.access,
    visibility: row.visibility === 'private' ? 'private' : 'public',
    hasPassword: row.hasPassword,
  }
}
