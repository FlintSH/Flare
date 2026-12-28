import { type FormEvent, type ReactNode, useState } from 'react'

import { TOOL_COPY, toolName } from '@/components/profile/tools/tool-catalog'
import { ToolOptions } from '@/components/profile/tools/tool-options'
import {
  DEFAULT_TOOL_SWITCHES,
  switchesFor,
} from '@/components/profile/tools/tool-switches'

import { saveBlobAsFile } from '@/lib/client/save-file'
import { ADMIN_SCOPES } from '@/lib/integrations/bearer-routes'

import { toast } from '@/hooks/use-toast'

import { runInDialog, sendCommand, useRefreshAfter } from './commands'
import {
  ExpiryField,
  NO_NAME,
  NameField,
  UploadSettingsField,
} from './connection-fields'
import {
  type ConnectionForm,
  KEEP_EXPIRY,
  UPLOAD_SCOPE,
  connectionSettings,
  tokenChanges,
  tokenTool,
} from './connection-model'
import { EditActions, SubmitActions } from './dialog-actions'
import { DialogStep } from './dialog-step'
import { ScopePicker } from './scope-picker'
import { type DialogState, SecretDialog, useCloseGuard } from './secret-dialog'
import { SecretStep, UploadExample } from './secret-step'
import type { ConnectionsEnv, Token, ToolDownload } from './types'

const SAVE_FAILED = 'Couldn’t save the connection. Try again.'
const REPLACE_FAILED = 'Couldn’t replace the token. Try again.'
const DOWNLOAD_FAILED = 'Couldn’t make a new file. Try again.'
const DELETE_FAILED = 'Couldn’t delete the connection. Try again.'
const NO_SCOPES = 'Choose at least one allowed action.'

type EditConnectionProps = {
  token: Token
  env: ConnectionsEnv
  onDeleted: () => void
}

/**
 * One connection, opened from its row: change what it is called, what it may
 * do, what its uploads get and when it expires, without changing its token.
 * From here it can also get a new token (a tool: a new file) or be deleted.
 */
export function EditConnectionDialog({
  children,
  ...props
}: EditConnectionProps & { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <SecretDialog
      open={open}
      onOpenChange={setOpen}
      trigger={children}
      // As wide as New connection, which holds the same fields.
      className="sm:max-w-xl"
      // Only a tool's form opens with a line under its title.
      described={props.token.tool !== null}
    >
      {/* Every opening starts from what the connection holds now. */}
      {(dialog) => <EditConnection {...props} dialog={dialog} />}
    </SecretDialog>
  )
}

/** The dialog's steps: the form, the question before a new token, the token. */
function EditConnection({
  onDeleted,
  ...props
}: EditConnectionProps & { dialog: DialogState }) {
  const { token, dialog } = props
  const [form, setForm] = useState<ConnectionForm>(() => ({
    name: token.name,
    scopes: token.scopes,
    settings: connectionSettings(token),
    expiry: KEEP_EXPIRY,
  }))
  const [view, setView] = useState<'form' | 'renew'>('form')
  const [error, setError] = useState('')
  const [secret, setSecret] = useState('')

  const changes = tokenChanges(token, form)
  const show = (next: typeof view) => {
    setView(next)
    setError('')
  }
  useCloseGuard(dialog, {
    unsaved: !!changes,
    back: view === 'renew' ? () => show('form') : undefined,
  })

  if (secret)
    return (
      <SecretStep
        secret={{ kind: 'token', value: secret }}
        onDone={dialog.close}
      >
        {token.scopes.includes(UPLOAD_SCOPE) && (
          <UploadExample token={secret} />
        )}
      </SecretStep>
    )

  const step = { ...props, error, onError: setError }
  if (view === 'renew')
    return (
      <RenewStep {...step} onBack={() => show('form')} onSecret={setSecret} />
    )

  return (
    <EditForm
      {...step}
      form={form}
      changes={changes}
      onChange={(next) => {
        setForm((current) => ({ ...current, ...next }))
        setError('')
      }}
      onRenew={() => show('renew')}
      onDeleted={onDeleted}
    />
  )
}

type EditStepProps = {
  token: Token
  env: ConnectionsEnv
  dialog: DialogState
  error: string
  onError: (error: string) => void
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
}: EditStepProps & {
  onBack: () => void
  onSecret: (secret: string) => void
}) {
  const { busy } = dialog
  const tool = tokenTool(token)
  const [switches, setSwitches] = useState(DEFAULT_TOOL_SWITCHES)
  const refresh = useRefreshAfter(env.refresh)
  const failed = tool ? DOWNLOAD_FAILED : REPLACE_FAILED

  async function renew(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    await runInDialog(dialog, onError, async () => {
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
    })
  }

  return (
    <DialogStep
      title={tool ? 'Download again' : 'Replace token'}
      description={
        tool
          ? 'Makes a new file. The one you downloaded before stops working.'
          : 'Makes a new token. The one you have now stops working.'
      }
      onSubmit={renew}
      error={error}
      footer={
        <SubmitActions dialog={dialog} onBack={onBack}>
          {renewLabel(tool, busy, switches)}
        </SubmitActions>
      }
    >
      {tool && (
        <ToolOptions
          tool={tool}
          name={token.name}
          switches={switches}
          onSwitchesChange={setSwitches}
          disabled={busy}
        />
      )}
    </DialogStep>
  )
}

function renewLabel(
  tool: ReturnType<typeof tokenTool>,
  busy: boolean,
  switches: typeof DEFAULT_TOOL_SWITCHES
) {
  if (!tool) return busy ? 'Replacing…' : 'Replace token'
  return busy ? 'Downloading…' : TOOL_COPY[tool].download(switches)
}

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
}: EditStepProps & {
  form: ConnectionForm
  /** What saving would send; null while nothing changed. */
  changes: Record<string, unknown> | null
  onChange: (next: Partial<ConnectionForm>) => void
  onRenew: () => void
  onDeleted: () => void
}) {
  const { busy } = dialog
  // A screenshot tool's connection only uploads; its permissions are fixed.
  const forTool = token.tool !== null
  const tool = tokenTool(token)
  const refresh = useRefreshAfter(env.refresh)
  const uploads = (forTool ? token.scopes : form.scopes).includes(UPLOAD_SCOPE)

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!changes) return
    if (!form.name.trim()) return onError(NO_NAME)
    if (!forTool && !form.scopes.length) return onError(NO_SCOPES)
    await runInDialog(dialog, onError, async () => {
      await sendCommand(
        { action: 'update-token', id: token.id, ...changes },
        SAVE_FAILED
      )
      toast({ title: 'Connection saved' })
      void refresh()
      dialog.close()
    })
  }

  const remove = () =>
    runInDialog(dialog, onError, async () => {
      await sendCommand({ action: 'delete-token', id: token.id }, DELETE_FAILED)
      toast({ title: 'Connection deleted' })
      void refresh()
      dialog.closeTo(onDeleted)
    })

  return (
    <DialogStep
      title="Edit connection"
      description={forTool && 'The file you downloaded keeps working.'}
      onSubmit={save}
      error={error}
      footerClassName="sm:justify-between"
      footer={
        <EditActions
          dialog={dialog}
          canSave={!!changes}
          name={token.name}
          removalDescription={
            forTool
              ? `${toolName(tool)} stops uploading with the file you downloaded.`
              : 'Anything that uses its token stops working.'
          }
          onDelete={() => void remove()}
          renewLabel={
            tool ? 'Download again' : forTool ? null : 'Replace token'
          }
          onRenew={onRenew}
        />
      }
    >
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
    </DialogStep>
  )
}
