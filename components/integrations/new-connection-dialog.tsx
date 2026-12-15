'use client'

import {
  type FormEvent,
  type ReactNode,
  type RefObject,
  useRef,
  useState,
} from 'react'

import { TOOL_COPY } from '@/components/profile/tools/tool-catalog'
import { ToolOptions } from '@/components/profile/tools/tool-options'
import { switchesFor } from '@/components/profile/tools/tool-switches'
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

import { saveBlobAsFile } from '@/lib/client/save-file'
import { holdsAdminScope } from '@/lib/integrations/bearer-routes'
import {
  UPLOADER_CLIENT_IDS,
  type UploaderClientId,
} from '@/lib/uploads/uploader-clients'
import { scrollFadeRef } from '@/lib/utils/scroll-fade'

import { useToast } from '@/hooks/use-toast'

import { ChipRadio } from './chip-radio'
import { sendCommand, useRefreshAfter, whileBusy } from './commands'
import { ConnectAgent } from './connect-agent'
import {
  ExpiryField,
  FormError,
  NO_NAME,
  NameField,
  UploadSettingsField,
} from './connection-fields'
import {
  type ConnectionDraft,
  UPLOAD_SCOPE,
  draftUnsaved,
  settingsFields,
  startingDraft,
} from './connection-model'
import { offeredScopes } from './scope-catalog'
import { ScopePicker } from './scope-picker'
import { type DialogState, SecretDialog, useCloseGuard } from './secret-dialog'
import { SecretStep, UploadExample } from './secret-step'
import { allowedLifetime, tokenExpiry } from './shared'
import type { ConnectionsEnv, ToolDownload } from './types'
import { useOrigin } from './use-origin'

/** What a new connection can be: a plain token, a screenshot tool, or an agent. */
export type NewKind = 'token' | 'agent' | UploaderClientId

const CREATE_FAILED = 'Could not create the token.'
const CONNECT_FAILED = 'Could not connect the tool.'
const NO_SCOPES = 'Choose at least one allowed action.'

/** The kinds this account can start, in the order the dialog offers them. */
function offeredKinds(
  env: ConnectionsEnv
): { value: NewKind; label: string }[] {
  return [
    { value: 'token', label: 'API token' },
    ...(env.tools
      ? UPLOADER_CLIENT_IDS.map((tool) => ({
          value: tool,
          label: TOOL_COPY[tool].name,
        }))
      : []),
    ...(env.mcpOn && env.agentUrl
      ? [{ value: 'agent' as const, label: 'AI agent' }]
      : []),
  ]
}

/** Whether the role may give a token the upload permission. */
const mayUpload = (env: ConnectionsEnv) =>
  offeredScopes(env.can, env.mcpOn, env.administration).some(
    ({ scope }) => scope === UPLOAD_SCOPE
  )

/**
 * The one way to start a connection: pick what to connect, fill in its form,
 * and finish with one button. A token ends on its secret, shown once; a
 * screenshot tool ends with its file saved.
 *
 * `children` holds the `DialogTrigger` that opens it, so focus returns to
 * that button when the dialog closes, however it was opened.
 */
export function NewConnectionDialog({
  open,
  start,
  onOpenChange,
  env,
  children,
}: {
  open: boolean
  /** What the dialog opens on. */
  start: NewKind
  onOpenChange: (open: boolean) => void
  env: ConnectionsEnv
  children: ReactNode
}) {
  const nameRef = useRef<HTMLInputElement>(null)
  return (
    <SecretDialog
      open={open}
      onOpenChange={onOpenChange}
      trigger={children}
      // The width the agent setup had as a dialog of its own: its commands
      // read better unbroken.
      className="sm:max-w-xl"
      onOpenAutoFocus={(event) => {
        // A token starts with its name, so typing is the first thing to do.
        // A tool opens on the choice of tool, which comes first anyway.
        if (start !== 'token' || !nameRef.current) return
        event.preventDefault()
        nameRef.current.focus()
      }}
    >
      {(dialog) => (
        <NewConnection
          start={start}
          env={env}
          dialog={dialog}
          nameRef={nameRef}
        />
      )}
    </SecretDialog>
  )
}

/** The dialog's steps: the form for the kind chosen, then what it made. */
function NewConnection({
  start,
  env,
  dialog,
  nameRef,
}: {
  start: NewKind
  env: ConnectionsEnv
  dialog: DialogState
  nameRef: RefObject<HTMLInputElement | null>
}) {
  const kinds = offeredKinds(env)
  const [picked, setPicked] = useState<NewKind | null>(null)
  const active = picked ?? start
  // Every kind keeps its part of the form while another is looked at.
  const [opened] = useState(() => startingDraft(mayUpload(env)))
  const [draft, setDraft] = useState(opened)
  const [error, setError] = useState('')
  const [secret, setSecret] = useState<{
    value: string
    uploads: boolean
  } | null>(null)
  // The address an agent's setup was written with once its token shows. The
  // setup stays on screen even if the server is turned off under it.
  const [setupUrl, setSetupUrl] = useState<string | null>(null)
  const origin = useOrigin()
  const refresh = useRefreshAfter(env.refresh)

  if (secret)
    return (
      <SecretStep
        secret={{ kind: 'token', value: secret.value }}
        onDone={dialog.close}
      >
        {secret.uploads && (
          <UploadExample origin={origin} token={secret.value} />
        )}
      </SecretStep>
    )

  // A kind that is not offered, or no longer is, gives way to the first.
  const kind = kinds.some(({ value }) => value === active)
    ? active
    : kinds[0].value
  const tool = kind === 'token' || kind === 'agent' ? null : kind
  const unsaved = draftUnsaved(draft, opened, tool ? TOOL_COPY[tool].name : '')
  const lead = kinds.length > 1 && (
    <ChipRadio
      compact={kind === 'agent'}
      label="What to connect"
      value={kind}
      onValueChange={(next) => {
        setPicked(next)
        setError('')
      }}
      options={kinds}
      disabled={dialog.busy}
    />
  )

  const agentUrl = setupUrl ?? env.agentUrl
  if (active === 'agent' && agentUrl)
    return (
      <ConnectAgent
        url={agentUrl}
        administration={env.administration}
        dialog={dialog}
        unsaved={unsaved}
        onCreated={() => {
          setSetupUrl(agentUrl)
          dialog.onSecret()
          void refresh()
        }}
        lead={lead}
      />
    )

  return (
    <NewForm
      tool={tool}
      lead={lead}
      env={env}
      dialog={dialog}
      nameRef={nameRef}
      draft={draft}
      unsaved={unsaved}
      error={error}
      onError={setError}
      onChange={(next) => {
        setDraft((current) => ({ ...current, ...next }))
        setError('')
      }}
      onSecret={setSecret}
    />
  )
}

/** The form for an API token, or for a screenshot tool. */
function NewForm({
  tool,
  lead,
  env,
  dialog,
  nameRef,
  draft,
  unsaved,
  error,
  onError,
  onChange,
  onSecret,
}: {
  /** The screenshot tool to connect; null for an API token. */
  tool: UploaderClientId | null
  /** The choice of what to connect. */
  lead: ReactNode
  env: ConnectionsEnv
  dialog: DialogState
  nameRef: RefObject<HTMLInputElement | null>
  draft: ConnectionDraft
  /** Whether closing now would lose something. */
  unsaved: boolean
  error: string
  onError: (error: string) => void
  onChange: (next: Partial<ConnectionDraft>) => void
  onSecret: (secret: { value: string; uploads: boolean }) => void
}) {
  const { busy } = dialog
  // "Upload files" was ticked by hand, so its settings open below the tick.
  const [revealed, setRevealed] = useState(false)
  const { toast } = useToast()
  const refresh = useRefreshAfter(env.refresh)
  useCloseGuard(dialog, { unsaved })

  const { scopes, settings, switches } = draft
  const name = draft.name ?? (tool ? TOOL_COPY[tool].name : '')
  const uploads = scopes.includes(UPLOAD_SCOPE)

  async function createToken() {
    const result = await sendCommand<{ secret?: string }>(
      {
        action: 'create-token',
        name,
        scopes,
        ...settingsFields(settings, uploads),
        expiresAt: tokenExpiry(
          Number(allowedLifetime(draft.lifetime, holdsAdminScope(scopes)))
        ),
      },
      CREATE_FAILED
    )
    if (!result.secret) throw new Error(CREATE_FAILED)
    dialog.onSecret()
    onSecret({ value: result.secret, uploads })
    void refresh()
  }

  async function connectTool(tool: UploaderClientId) {
    const { download } = await sendCommand<{ download: ToolDownload }>(
      {
        action: 'connect-tool',
        tool,
        name,
        toolOptions: switchesFor(tool, switches),
        ...settingsFields(settings, true),
      },
      CONNECT_FAILED
    )
    saveBlobAsFile(
      new Blob([download.content], { type: download.contentType }),
      download.filename
    )
    toast(TOOL_COPY[tool].downloaded)
    void refresh()
    dialog.close()
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!name.trim()) return onError(NO_NAME)
    if (!tool && !scopes.length) return onError(NO_SCOPES)
    onError('')
    onError(
      await whileBusy(
        dialog,
        () => (tool ? connectTool(tool) : createToken()),
        tool ? CONNECT_FAILED : CREATE_FAILED
      )
    )
  }

  return (
    <>
      <DialogHeader className="shrink-0">
        <DialogTitle>New connection</DialogTitle>
        <DialogDescription>
          {tool
            ? TOOL_COPY[tool].about
            : 'For your own apps and scripts. The token is shown once, after you create it.'}
        </DialogDescription>
      </DialogHeader>
      <form
        onSubmit={submit}
        noValidate
        className="flex min-h-0 flex-1 flex-col"
      >
        <div ref={scrollFadeRef} className={formDialogBodyClassName}>
          {lead}
          <NameField
            value={name}
            onChange={(next) => onChange({ name: next })}
            placeholder={tool ? undefined : 'My automation script'}
            disabled={busy}
            inputRef={nameRef}
          />
          {tool ? (
            <>
              <ToolOptions
                tool={tool}
                name={name}
                switches={switches}
                onSwitchesChange={(next) => onChange({ switches: next })}
                disabled={busy}
              />
              <UploadSettingsField
                value={settings}
                onChange={(next) => onChange({ settings: next })}
                base={env.uploadBase}
                profiles={env.profiles}
                disabled={busy}
              />
              <p className="text-pretty text-xs text-muted-foreground">
                The file includes this connection’s token. Keep it private.
              </p>
            </>
          ) : (
            <>
              <fieldset disabled={busy}>
                <legend className="mb-2 text-sm font-medium">
                  Allowed actions
                </legend>
                <ScopePicker
                  selected={scopes}
                  onChange={(next) => {
                    setRevealed(next.includes(UPLOAD_SCOPE) && !uploads)
                    onChange({ scopes: next })
                  }}
                  can={env.can}
                  mcp={env.mcpOn}
                  administration={env.administration}
                  credential="token"
                />
              </fieldset>
              {uploads && (
                <UploadSettingsField
                  value={settings}
                  onChange={(next) => onChange({ settings: next })}
                  base={env.uploadBase}
                  profiles={env.profiles}
                  disabled={busy}
                  revealed={revealed}
                />
              )}
              <ExpiryField
                value={draft.lifetime}
                onChange={(next) => onChange({ lifetime: next })}
                scopes={scopes}
                disabled={busy}
              />
            </>
          )}
          <FormError error={error} />
        </div>
        <DialogFooter className={formDialogFooterClassName}>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={dialog.close}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {tool
              ? busy
                ? 'Downloading…'
                : TOOL_COPY[tool].download(switches)
              : busy
                ? 'Creating…'
                : 'Create token'}
          </Button>
        </DialogFooter>
      </form>
    </>
  )
}
