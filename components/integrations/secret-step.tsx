import type { ReactNode } from 'react'

import { Button } from '@/components/ui/button'

import { SHARE_LINK_PATH } from '@/lib/uploads/uploader-clients/catalog'

import { Snippet } from './connect-agent'
import { DialogStep } from './dialog-step'

/** A secret the server answers once: a token, or a webhook's signing secret. */
export type Secret = { kind: 'token' | 'webhook'; value: string }

/** The last step of a dialog that made a secret. Call `onSecret` before it shows. */
export function SecretStep({
  secret,
  children,
  onDone,
}: {
  secret: Secret
  children?: ReactNode
  onDone: () => void
}) {
  const token = secret.kind === 'token'
  return (
    <DialogStep
      title={token ? 'Save your API token' : 'Save your signing secret'}
      description="It won’t be shown again."
      footer={<Button onClick={onDone}>Done</Button>}
    >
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
    </DialogStep>
  )
}

export function UploadExample({ token }: { token: string }) {
  return (
    <Snippet
      snippet={{
        id: 'upload',
        title: 'Upload a file',
        note: `Send the file as \`file\` with the authorization header. Find the link at \`${SHARE_LINK_PATH}\` in the response.`,
        language: 'shell',
        code: `curl -H "Authorization: Bearer ${token}" -F "file=@photo.png" ${window.location.origin}/api/files`,
      }}
      name="the upload command"
      titled
    />
  )
}
