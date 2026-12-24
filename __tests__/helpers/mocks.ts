/** `lib/auth/client` with somebody signed in who holds `permissions()`. */
export const signedInClient = (permissions: () => string[]) => ({
  useSession: () => ({
    status: 'authenticated',
    data: {
      user: {
        id: 'ada',
        sessionId: 'ada-browser',
        permissions: permissions(),
      },
    },
  }),
})

/** What a member who uploads usually holds. */
export const UPLOADER = [
  'files.upload',
  'files.share',
  'files.delete',
  'folders.manage',
  'tags.manage',
  'uploadProfiles.manage',
]

export const json = (body: unknown, status = 200) =>
  Response.json(body, { status })
