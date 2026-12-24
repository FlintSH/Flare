'use client'

import { type FormEvent, type ReactNode, useState } from 'react'

import { AlertTriangle } from 'lucide-react'

import { TOOL_COPY, toolName } from '@/components/profile/tools/tool-catalog'
import { ToolOptions } from '@/components/profile/tools/tool-options'
import {
  DEFAULT_TOOL_SWITCHES,
  switchesFor,
} from '@/components/profile/tools/tool-switches'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import {
  formDialogBodyClassName,
  formDialogFooterClassName,
} from '@/components/shared/form-styles'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

import { saveBlobAsFile } from '@/lib/client/save-file'
import { ADMIN_SCOPES } from '@/lib/integrations/bearer-routes'
import { cn } from '@/lib/utils'
import { scrollFadeRef } from '@/lib/utils/scroll-fade'

import { useToast } from '@/hooks/use-toast'

import { sendCommand, useRefreshAfter, whileBusy } from './commands'
import {
  ExpiryField,
  FormError,
  NO_NAME,
  NameField,
  UploadSettingsField,
} from './connection-fields'
import {
  type ConnectionForm,
  KEEP_EXPIRY,
  UPLOAD_SCOPE,
  connectionSettings,
  profileGone,
  tokenChanges,
  tokenTool,
} from './connection-model'
import { ScopePicker } from './scope-picker'
import { type DialogState, SecretDialog, useCloseGuard } from './secret-dialog'
import { SecretStep, UploadExample } from './secret-step'
import type { ConnectionsEnv, Token, ToolDownload } from './types'
import { useOrigin } from './use-origin'

const SAVE_FAILED = 'Couldn’t save the connection. Try again.'
const REPLACE_FAILED = 'Couldn’t replace the token. Try again.'
const DOWNLOAD_FAILED = 'Couldn’t make a new file. Try again.'
const DELETE_FAILED = 'Couldn’t delete the connection. Try again.'
const NO_SCOPES = 'Choose at least one allowed action.'

/**
 * One connection, opened from its row: change what it is called, what it may
 * do, what its uploads get and when it expires, without changing its token.
 * From here it can also get a new token (a tool: a new file) or be deleted.
 *
 * `children` holds the `DialogTrigger`, the row itself, so focus returns to
 * the row when the dialog closes. Once the connection is deleted the row is
 * gone, and `onDeleted` takes the focus instead.
 */
export function EditConnectionDialog({
  token,
  env,
  onDeleted,
  children,
}: {
  token: Token
  env: ConnectionsEnv
  /** The connection is gone, and its row with it. */
  onDeleted: () => void
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <SecretDialog
      open={open}
      onOpenChange={setOpen}
      trigger={children}
      // As wide as New connection, which holds the same fields.
      className="sm:max-w-xl"
      // Only a tool's form opens with a line under its title.
      described={token.tool !== null}
    >
      {/* Every opening starts from what the connection holds now. */}
      {(dialog) => (
        <EditConnection
          token={token}
          env={env}
          dialog={dialog}
          onDeleted={onDeleted}
        />
      )}
    </SecretDialog>
  )
}

/** The dialog's steps: the form, the question before a new token, the token. */
function EditConnection({
  token,
  env,
  dialog,
  onDeleted,
}: {
  token: Token
  env: ConnectionsEnv
  dialog: DialogState
  onDeleted: () => void
}) {
  const [form, setForm] = useState<ConnectionForm>(() => ({
    name: token.name,
    scopes: token.scopes,
    settings: connectionSettings(token, env.profiles),
    expiry: KEEP_EXPIRY,
  }))
  // What saving would send before anyone changes anything: nothing, or the
  // move off a profile that is gone. That much is not a change to lose.
  const [untouched] = useState(() => JSON.stringify(tokenChanges(token, form)))
  const [view, setView] = useState<'form' | 'renew'>('form')
  const [error, setError] = useState('')
  const [secret, setSecret] = useState('')
  const origin = useOrigin()

  const changes = tokenChanges(token, form)
  const show = (next: typeof view) => {
    setView(next)
    setError('')
  }
  useCloseGuard(dialog, {
    unsaved: JSON.stringify(changes) !== untouched,
    back: view === 'renew' ? () => show('form') : undefined,
  })

  if (secret)
    return (
      <SecretStep
        secret={{ kind: 'token', value: secret }}
        onDone={dialog.close}
      >
        {token.scopes.includes(UPLOAD_SCOPE) && (
          <UploadExample origin={origin} token={secret} />
        )}
      </SecretStep>
    )

  if (view === 'renew')
    return (
      <RenewStep
        token={token}
        env={env}
        dialog={dialog}
        error={error}
        onError={setError}
        onBack={() => show('form')}
        onSecret={setSecret}
      />
    )

  return (
    <EditForm
      token={token}
      env={env}
      dialog={dialog}
      form={form}
      changes={changes}
      error={error}
      onError={setError}
      onChange={(next) => {
        setForm((current) => ({ ...current, ...next }))
        setError('')
      }}
      onRenew={() => show('renew')}
      onDeleted={onDeleted}
    />
  )
}

/**
 * The question before a connection gets a new token: what stops working. A
 * screenshot tool gets its file again, with the tool's switches to set.
 */
function RenewStep({
  token,
  env,
  dialog,
  error,
  onError,
  onBack,
  onSecret,
}: {
  token: Token
  env: ConnectionsEnv
  dialog: DialogState
  error: string
  onError: (error: string) => void
  onBack: () => void
  onSecret: (secret: string) => void
}) {
  const { busy } = dialog
  const tool = tokenTool(token)
  const [switches, setSwitches] = useState(DEFAULT_TOOL_SWITCHES)
  const { toast } = useToast()
  const refresh = useRefreshAfter(env.refresh)
  const failed = tool ? DOWNLOAD_FAILED : REPLACE_FAILED

  async function renew(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    onError('')
    onError(
      await whileBusy(
        dialog,
        async () => {
          const result = await sendCommand<{
            secret?: string
            download?: ToolDownload
          }>(
            {
              action: 'rotate-token',
              id: token.id,
              toolOptions: tool ? switchesFor(tool, switches) : undefined,
            },
            failed
          )
          void refresh()
          if (result.download && tool) {
            saveBlobAsFile(
              new Blob([result.download.content], {
                type: result.download.contentType,
              }),
              result.download.filename
            )
            toast(TOOL_COPY[tool].downloaded)
            return dialog.close()
          }
          if (!result.secret) throw new Error(failed)
          dialog.onSecret()
          onSecret(result.secret)
        },
        failed
      )
    )
  }

  return (
    <>
      <DialogHeader className="shrink-0">
        <DialogTitle>{tool ? 'Download again' : 'Replace token'}</DialogTitle>
        <DialogDescription>
          {tool
            ? 'Makes a new file. The one you downloaded before stops working.'
            : 'Makes a new token. The one you have now stops working.'}
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={renew} className="flex min-h-0 flex-1 flex-col">
        <div ref={scrollFadeRef} className={formDialogBodyClassName}>
          {tool && (
            <ToolOptions
              tool={tool}
              name={token.name}
              switches={switches}
              onSwitchesChange={setSwitches}
              disabled={busy}
            />
          )}
          <FormError error={error} />
        </div>
        <DialogFooter className={formDialogFooterClassName}>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onBack}
          >
            Back
          </Button>
          <Button type="submit" disabled={busy}>
            {renewLabel(tool, busy, switches)}
          </Button>
        </DialogFooter>
      </form>
    </>
  )
}

/** The button that makes the new token, or the tool's new file. */
function renewLabel(
  tool: ReturnType<typeof tokenTool>,
  busy: boolean,
  switches: typeof DEFAULT_TOOL_SWITCHES
) {
  if (!tool) return busy ? 'Replacing…' : 'Replace token'
  return busy ? 'Downloading…' : TOOL_COPY[tool].download(switches)
}

/** The connection's fields, with Save and the ways to renew or delete it. */
function EditForm({
  token,
  env,
  dialog,
  form,
  changes,
  error,
  onError,
  onChange,
  onRenew,
  onDeleted,
}: {
  token: Token
  env: ConnectionsEnv
  dialog: DialogState
  form: ConnectionForm
  /** What saving would send; null while nothing changed. */
  changes: Record<string, unknown> | null
  error: string
  onError: (error: string) => void
  onChange: (next: Partial<ConnectionForm>) => void
  onRenew: () => void
  onDeleted: () => void
}) {
  const { busy } = dialog
  // A screenshot tool's connection only uploads; its permissions are fixed.
  const forTool = token.tool !== null
  const tool = tokenTool(token)
  const { toast } = useToast()
  const refresh = useRefreshAfter(env.refresh)
  const uploads = (forTool ? token.scopes : form.scopes).includes(UPLOAD_SCOPE)

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!changes) return
    if (!form.name.trim()) return onError(NO_NAME)
    if (!forTool && !form.scopes.length) return onError(NO_SCOPES)
    onError('')
    onError(
      await whileBusy(
        dialog,
        async () => {
          await sendCommand(
            { action: 'update-token', id: token.id, ...changes },
            SAVE_FAILED
          )
          toast({ title: 'Connection saved' })
          void refresh()
          dialog.close()
        },
        SAVE_FAILED
      )
    )
  }

  async function remove() {
    onError('')
    onError(
      await whileBusy(
        dialog,
        async () => {
          await sendCommand(
            { action: 'delete-token', id: token.id },
            DELETE_FAILED
          )
          toast({ title: 'Connection deleted' })
          void refresh()
          dialog.closeTo(onDeleted)
        },
        DELETE_FAILED
      )
    )
  }

  return (
    <>
      <DialogHeader className="shrink-0">
        <DialogTitle>Edit connection</DialogTitle>
        {forTool && (
          <DialogDescription>
            The file you downloaded keeps working.
          </DialogDescription>
        )}
      </DialogHeader>
      <form onSubmit={save} noValidate className="flex min-h-0 flex-1 flex-col">
        <div ref={scrollFadeRef} className={formDialogBodyClassName}>
          {uploads && profileGone(token, env.profiles) && (
            <Alert variant="warning" role="status">
              <AlertTriangle aria-hidden="true" />
              <AlertDescription>
                Its upload profile was deleted, so uploads fail. Save to upload
                with the settings below.
              </AlertDescription>
            </Alert>
          )}
          <NameField
            value={form.name}
            onChange={(name) => onChange({ name })}
            disabled={busy}
          />
          {!forTool && (
            <fieldset disabled={busy}>
              <legend className="mb-2 text-sm font-semibold">
                Allowed actions
              </legend>
              <ScopePicker
                selected={form.scopes}
                onChange={(scopes) => onChange({ scopes })}
                can={env.can}
                mcp={env.mcpOn}
                administration={env.administration}
                credential="token"
                held={token.scopes}
                // An administration permission is granted only when a token
                // is created, so one this token lacks cannot be added.
                locked={ADMIN_SCOPES.filter(
                  (scope) => !token.scopes.includes(scope)
                )}
              />
            </fieldset>
          )}
          {uploads && (
            <UploadSettingsField
              value={form.settings}
              onChange={(settings) => onChange({ settings })}
              base={env.uploadBase}
              profiles={env.profiles}
              disabled={busy}
            />
          )}
          {/* A tool's connection is made without an expiry and keeps none. */}
          {!forTool && (
            <ExpiryField
              value={form.expiry}
              onChange={(expiry) => onChange({ expiry })}
              scopes={form.scopes}
              token={token}
              disabled={busy}
            />
          )}
          <FormError error={error} />
        </div>
        <DialogFooter
          className={cn(formDialogFooterClassName, 'sm:justify-between')}
        >
          <div className="grid grid-cols-2 gap-2 sm:flex">
            <ConfirmDialog
              trigger={
                <Button
                  type="button"
                  variant="ghost"
                  className="text-destructive hover:bg-danger/10 hover:text-destructive"
                  disabled={busy}
                >
                  Delete
                </Button>
              }
              confirmLabel="Delete"
              destructive
              title={`Delete ${token.name}?`}
              description={
                forTool
                  ? `${toolName(tool)} stops uploading with the file you downloaded.`
                  : 'Anything that uses its token stops working.'
              }
              onConfirm={() => void remove()}
            />
            {/* A tool this version does not know has no file to make again. */}
            {(tool || !forTool) && (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={onRenew}
              >
                {tool ? 'Download again' : 'Replace token'}
              </Button>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2 sm:flex">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={dialog.close}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !changes}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </DialogFooter>
      </form>
    </>
  )
}
