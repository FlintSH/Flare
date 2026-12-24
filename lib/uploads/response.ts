/** What Flare answers about a file it stored. */
export type UploadResponse = {
  id: string
  url: string
  pageUrl: string
  name: string
  size: number
  type: string
}

/** The stored file a reply names. A proxy's own 200 page names none. */
export function parseUploadResponse(file: unknown): UploadResponse {
  if (typeof (file as UploadResponse | null | undefined)?.url !== 'string')
    throw new Error('Could not read the upload response.')
  return file as UploadResponse
}
