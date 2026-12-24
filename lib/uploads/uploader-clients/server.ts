import { HttpError } from '@/lib/http/errors'
import { publicOrigin } from '@/lib/security/public-origin'

import { uploaderClients } from '.'
import {
  SHARE_LINK_PATH,
  type UploaderClientId,
  type UploaderOptions,
} from './catalog'
import { bashScript, flameshotScript, spectacleScript } from './scripts'

interface UploaderTarget {
  /** The public `/api/files` URL. */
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
 * A tool's file for one named token. The token carries its upload settings
 * itself, so the file selects no profile.
 */
export function uploaderFile<Id extends UploaderClientId>(
  id: Id,
  options: UploaderOptions<Id>,
  credential: {
    /** The secret the tool sends as its bearer token. */
    token: string
    label: string
    accountName: string | null
  }
): UploaderFile {
  const client = uploaderClients[id]
  return {
    filename: `${filenameStem(credential.accountName)}-${client.fileName(options)}`,
    contentType: client.contentType,
    content: renderers[id](
      {
        uploadUrl: publicUploadUrl(),
        token: credential.token,
        label: credential.label,
      },
      options
    ),
  }
}
