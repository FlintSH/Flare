'use client'

import type { ReactNode } from 'react'

import {
  formDialogBodyClassName,
  formDialogFooterClassName,
} from '@/components/shared/form-styles'
import { Button } from '@/components/ui/button'
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

import { SHARE_LINK_PATH } from '@/lib/uploads/uploader-clients/catalog'
import { scrollFadeRef } from '@/lib/utils/scroll-fade'

import { Snippet } from './connect-agent'

/** A secret the server answers once: a token, or a webhook's signing secret. */
export type Secret = { kind: 'token' | 'webhook'; value: string }

/**
 * The last step of a dialog that made a secret: the secret, shown this once,
 * with a way to copy it. The dialog holding it should not close on a click
 * outside while this shows.
 */
export function SecretStep({
  secret,
  children,
  onDone,
}: {
  secret: Secret
  /** What to do with it, under the secret. */
  children?: ReactNode
  onDone: () => void
}) {
  const token = secret.kind === 'token'
  return (
    <>
      <DialogHeader className="shrink-0">
        <DialogTitle>
          {token ? 'Save your API token' : 'Save your signing secret'}
        </DialogTitle>
        <DialogDescription>It won’t be shown again.</DialogDescription>
      </DialogHeader>
      <div className="flex min-h-0 flex-1 flex-col">
        <div ref={scrollFadeRef} className={formDialogBodyClassName}>
          <Snippet
            snippet={{
              id: 'secret',
              title: '',
              language: 'text',
              code: secret.value,
            }}
            name={token ? 'the token' : 'the signing secret'}
          />
          {children}
        </div>
        <DialogFooter className={formDialogFooterClassName}>
          <Button onClick={onDone}>Done</Button>
        </DialogFooter>
      </div>
    </>
  )
}

/**
 * How to upload with a token by hand: one command, and what any other
 * uploader needs to know to do the same.
 */
export function UploadExample({
  origin,
  token,
}: {
  /** Where this page was opened; the upload address is under it. */
  origin: string
  token: string
}) {
  return (
    <Snippet
      snippet={{
        id: 'upload',
        title: 'Upload a file',
        note: `Send the file as \`file\` with the authorization header. Find the link at \`${SHARE_LINK_PATH}\` in the response.`,
        language: 'shell',
        code: `curl -H "Authorization: Bearer ${token}" -F "file=@photo.png" ${origin}/api/files`,
      }}
      name="the upload command"
      titled
    />
  )
}
