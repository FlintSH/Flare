import { z } from 'zod'

import { prisma } from '@/lib/database/prisma'
import { requireSession } from '@/lib/http/access'
import { HttpError } from '@/lib/http/errors'
import { parseInput, readJson } from '@/lib/http/request'
import { publicOrigin } from '@/lib/security/public-origin'
import { generatorProfile } from '@/lib/uploads/profiles'

import { uploaderClients } from '.'
import {
  SHARE_LINK_PATH,
  UPLOADER_DOWNLOAD_PERMISSION,
  type UploaderClientId,
  type UploaderOptions,
} from './catalog'
import { bashScript, flameshotScript, spectacleScript } from './scripts'

interface UploaderTarget {
  /** The public `/api/files` URL, selecting the profile when there is one. */
  uploadUrl: URL
  token: string
  /** What iTake names this uploader after. */
  label: string
}

/**
 * Installed tools upload to the public server URL, without a query or
 * fragment. A base path is kept.
 */
function publicUploadUrl() {
  const url = process.env.NEXTAUTH_URL
    ? publicOrigin()
    : process.env.NODE_ENV === 'development'
      ? new URL('http://localhost:3000')
      : null
  if (!url || url.search || url.hash)
    throw new HttpError(500, 'Invalid server URL configuration')
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/api/files`
  return url
}

/** The download's name starts with the account name, made header-safe. */
const filenameStem = (accountName: string | null) =>
  (accountName || 'user').toLowerCase().replace(/[^a-z0-9-]/g, '-')

const json = (value: unknown) => JSON.stringify(value, null, 2)

const renderers: {
  [Id in UploaderClientId]: (
    target: UploaderTarget,
    options: UploaderOptions<Id>
  ) => string
} = {
  sharex: ({ uploadUrl, token }) =>
    json({
      Version: '15.0.0',
      Name: 'Flare',
      DestinationType: 'ImageUploader, TextUploader, FileUploader',
      RequestMethod: 'POST',
      RequestURL: uploadUrl.toString(),
      Headers: { Authorization: `Bearer ${token}` },
      Body: 'MultipartFormData',
      FileFormName: 'file',
      URL: `{json:${SHARE_LINK_PATH}}`,
      ThumbnailURL: `{json:${SHARE_LINK_PATH}}`,
      DeletionURL: '',
      ErrorMessage: '{json:error}',
    }),
  // iTake's .itup format reads the share link with a JSON dot path.
  itake: ({ uploadUrl, token, label }) =>
    json({
      name: `Flare — ${label}`,
      request: {
        url: uploadUrl.toString(),
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      },
      body: { type: 'multipart', fileField: 'file', fields: {} },
      response: { linkPath: SHARE_LINK_PATH },
    }),
  flameshot: flameshotScript,
  spectacle: spectacleScript,
  bash: bashScript,
}

/** A tool's ready-to-use file. It holds a credential: never cache or log it. */
export interface UploaderFile {
  filename: string
  contentType: string
  content: string
}

/**
 * A tool's own switches as a request sent them, with the tool's defaults for
 * the ones left out. Null when a switch has a value the tool does not take.
 */
export function uploaderToolOptions<Id extends UploaderClientId>(
  id: Id,
  given: Record<string, unknown> = {}
): UploaderOptions<Id> | null {
  const client = uploaderClients[id]
  const parsed = client.options.safeParse({ ...client.defaults, ...given })
  return parsed.success ? parsed.data : null
}

/**
 * A tool's file for one credential. A named token made for the tool carries
 * its upload settings itself, so its file selects no profile: pass
 * `profileId` only for the account's upload token, which has none.
 */
export function uploaderFile<Id extends UploaderClientId>(
  id: Id,
  options: UploaderOptions<Id>,
  credential: {
    /** The secret the tool sends as its bearer token. */
    token: string
    label: string
    accountName: string | null
    profileId?: string
  }
): UploaderFile {
  const client = uploaderClients[id]
  const uploadUrl = publicUploadUrl()
  if (credential.profileId)
    uploadUrl.searchParams.set('profileId', credential.profileId)
  return {
    filename: `${filenameStem(credential.accountName)}-${client.fileName(options)}`,
    contentType: client.contentType,
    content: renderers[id](
      { uploadUrl, token: credential.token, label: credential.label },
      options
    ),
  }
}

/**
 * POST bodies may also name the profile, as earlier dashboards did; it wins
 * over the query.
 */
const postedProfile = z.object({ profileId: z.string().max(100).optional() })

/**
 * The download routes under `/api/profile`, which hand out the account's
 * upload token. Every client file is a credential: saved as a file and never
 * cached.
 */
export async function uploaderClientResponse<Id extends UploaderClientId>(
  id: Id,
  request: Request
): Promise<Response> {
  const { user } = await requireSession(request, UPLOADER_DOWNLOAD_PERMISSION)
  const client = uploaderClients[id]
  const body = client.method === 'POST' ? await readJson(request) : {}
  const { profileId } = parseInput(postedProfile, body)
  const options = parseInput(client.options, body)
  const account = await prisma.user.findUnique({
    where: { id: user.id },
    select: { uploadToken: true, name: true },
  })
  if (!account) throw new HttpError(404, 'User not found')
  const profile = await generatorProfile(
    user.id,
    profileId ?? new URL(request.url).searchParams.get('profileId')
  )
  const file = uploaderFile(id, options, {
    token: account.uploadToken,
    label: profile?.name ?? 'Account defaults',
    accountName: account.name,
    profileId: profile?.id,
  })
  return new Response(file.content, {
    headers: {
      'Content-Type': file.contentType,
      'Content-Disposition': `attachment; filename="${file.filename}"`,
      'Cache-Control': 'private, no-store',
    },
  })
}
