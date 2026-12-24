'use client'

import { type FormEvent, useId, useRef, useState } from 'react'

import { Send } from 'lucide-react'

import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import {
  formDialogBodyClassName,
  formDialogFooterClassName,
} from '@/components/shared/form-styles'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

import { WEBHOOK_URL_MAX_LENGTH } from '@/lib/integrations/limits'
import { cn } from '@/lib/utils'
import { scrollFadeRef } from '@/lib/utils/scroll-fade'

import { useNewIntent } from '@/hooks/use-new-intent'
import { useToast } from '@/hooks/use-toast'

import { ActionCardHeader, AddTrigger } from './action-card-header'
import {
  type Refresh,
  type Run,
  failureReason,
  sendCommand,
  useRun,
} from './commands'
import { FormError, NO_NAME, NameField } from './connection-fields'
import { RowButton, RowText, rowClassName } from './row-parts'
import { type DialogState, SecretDialog, useCloseGuard } from './secret-dialog'
import { SecretStep } from './secret-step'
import type { Hook, Snapshot } from './types'

const SAVE_FAILED = 'Couldn’t save the webhook. Try again.'

/** A webhook's two fields: what it is called, and where its events go. */
function WebhookFields({
  name,
  url,
  onChange,
  disabled,
}: {
  name: string
  url: string
  onChange: (next: { name?: string; url?: string }) => void
  disabled: boolean
}) {
  const id = useId()
  return (
    <>
      <NameField
        value={name}
        onChange={(name) => onChange({ name })}
        placeholder="My automation server"
        disabled={disabled}
      />
      <div className="space-y-2">
        <Label htmlFor={id}>Receiver URL</Label>
        <Input
          id={id}
          type="url"
          value={url}
          onChange={(event) => onChange({ url: event.target.value })}
          placeholder="https://automation.example.com/flare"
          required
          maxLength={WEBHOOK_URL_MAX_LENGTH}
          disabled={disabled}
        />
        <p className="text-xs text-muted-foreground">
          File contents and passwords are never sent.
        </p>
      </div>
    </>
  )
}

/**
 * Sends one command from a dialog; resolves to what it answered, or shows the
 * refusal through `onError` and resolves to null.
 */
async function attempt<T>(
  command: Record<string, unknown>,
  dialog: { onBusyChange: (busy: boolean) => void },
  onError: (error: string) => void
): Promise<T | null> {
  dialog.onBusyChange(true)
  onError('')
  const result = await sendCommand<T>(command, SAVE_FAILED)
    .then(
      (answer) => ({ answer }),
      (reason: unknown) => ({ failed: failureReason(reason, SAVE_FAILED) })
    )
    .finally(() => dialog.onBusyChange(false))
  if ('failed' in result) {
    onError(result.failed)
    return null
  }
  return result.answer
}

/** The webhooks that tell the account's own services about its uploads. */
export function WebhooksCard({
  data,
  refresh,
}: {
  /** The account's integrations; undefined until they load. */
  data?: Snapshot
  refresh: Refresh
}) {
  const [adding, setAdding] = useState(false)
  const addButton = useRef<HTMLButtonElement>(null)
  const { busy, run } = useRun(refresh)
  useNewIntent('webhook', () => setAdding(true), !!data)

  return (
    <SecretDialog
      open={adding}
      onOpenChange={setAdding}
      trigger={
        <Card id="webhooks" className="min-w-0 scroll-mt-28">
          <ActionCardHeader
            title="Webhooks"
            description="Notify your service when an upload is ready."
          >
            <AddTrigger buttonRef={addButton} disabled={!data}>
              New webhook
            </AddTrigger>
          </ActionCardHeader>
          <CardContent>
            {!data && (
              <p role="status" className="text-sm text-muted-foreground">
                Loading webhooks…
              </p>
            )}
            {data?.webhooks.length === 0 && (
              <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
                No webhooks yet.
              </p>
            )}
            {!!data?.webhooks.length && (
              <ul aria-label="Webhooks" className="space-y-3">
                {data.webhooks.map((hook) => (
                  <WebhookRow
                    key={hook.id}
                    hook={hook}
                    busy={busy}
                    run={run}
                    refresh={refresh}
                    // A deleted row took the focus with it.
                    onDeleted={() => addButton.current?.focus()}
                  />
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      }
    >
      {(dialog) => <NewWebhook dialog={dialog} refresh={refresh} />}
    </SecretDialog>
  )
}

function NewWebhook({
  dialog,
  refresh,
}: {
  dialog: DialogState
  refresh: Refresh
}) {
  const [fields, setFields] = useState({ name: '', url: '' })
  const [error, setError] = useState('')
  const [secret, setSecret] = useState('')
  useCloseGuard(dialog, { unsaved: !!(fields.name.trim() || fields.url) })

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!fields.name.trim()) return setError(NO_NAME)
    const result = await attempt<{ secret?: string }>(
      { action: 'create-webhook', ...fields },
      dialog,
      setError
    )
    if (!result) return
    void refresh()
    if (!result.secret) return dialog.close()
    dialog.onSecret()
    setSecret(result.secret)
  }

  if (secret)
    return (
      <SecretStep
        secret={{ kind: 'webhook', value: secret }}
        onDone={dialog.close}
      />
    )
  return (
    <>
      <DialogHeader className="shrink-0">
        <DialogTitle>New webhook</DialogTitle>
        <DialogDescription>
          You’ll see the signing secret only once.
        </DialogDescription>
      </DialogHeader>
      <form
        onSubmit={create}
        noValidate
        className="flex min-h-0 flex-1 flex-col"
      >
        <div ref={scrollFadeRef} className={formDialogBodyClassName}>
          <WebhookFields
            {...fields}
            onChange={(next) => {
              setFields((current) => ({ ...current, ...next }))
              setError('')
            }}
            disabled={dialog.busy}
          />
          <FormError error={error} />
        </div>
        <DialogFooter className={formDialogFooterClassName}>
          <Button
            type="button"
            variant="outline"
            disabled={dialog.busy}
            onClick={dialog.close}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={dialog.busy}>
            {dialog.busy ? 'Creating…' : 'Create webhook'}
          </Button>
        </DialogFooter>
      </form>
    </>
  )
}

function WebhookRow({
  hook,
  busy,
  run,
  refresh,
  onDeleted,
}: {
  hook: Hook
  /** A row's command is running. */
  busy: boolean
  run: Run
  refresh: Refresh
  onDeleted: () => void
}) {
  const [editing, setEditing] = useState(false)
  return (
    <li className={rowClassName}>
      <SecretDialog
        open={editing}
        onOpenChange={setEditing}
        trigger={
          <DialogTrigger asChild>
            <RowButton className="pb-3">
              <RowText
                name={hook.name}
                // Status follows the title on its line, like every status
                // badge on the profile tabs.
                badge={
                  <Badge variant={hook.enabled ? 'success' : 'neutral'}>
                    {hook.enabled ? 'Enabled' : 'Paused'}
                  </Badge>
                }
                meta={[
                  {
                    key: 'url',
                    text: hook.url,
                    wrap: true,
                    className: 'break-all',
                  },
                ]}
              />
            </RowButton>
          </DialogTrigger>
        }
      >
        {(dialog) => (
          <EditWebhook
            hook={hook}
            dialog={dialog}
            refresh={refresh}
            onDeleted={onDeleted}
          />
        )}
      </SecretDialog>
      <div className="flex flex-wrap gap-2 px-4 pb-4">
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !hook.enabled}
          onClick={() =>
            void run(
              { action: 'test-webhook', id: hook.id },
              'Test queued. Check Delivery history.'
            )
          }
        >
          <Send />
          Send test
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() =>
            void run(
              {
                action: 'toggle-webhook',
                id: hook.id,
                enabled: !hook.enabled,
              },
              hook.enabled
                ? 'Webhook paused. Pending deliveries cancelled.'
                : 'Webhook enabled'
            )
          }
        >
          {hook.enabled ? 'Pause' : 'Enable'}
        </Button>
      </div>
    </li>
  )
}

/**
 * One webhook, opened from its row: change its name or address, get a new
 * signing secret, or delete it. Its secret and queued deliveries stay as
 * they are when it is saved.
 */
function EditWebhook({
  hook,
  dialog,
  refresh,
  onDeleted,
}: {
  hook: Hook
  dialog: DialogState
  refresh: Refresh
  onDeleted: () => void
}) {
  const { toast } = useToast()
  const [fields, setFields] = useState({ name: hook.name, url: hook.url })
  const [view, setView] = useState<'form' | 'replace'>('form')
  const [error, setError] = useState('')
  const [secret, setSecret] = useState('')

  const name = fields.name.trim()
  const changes = {
    ...(name && name !== hook.name && { name }),
    ...(fields.url !== hook.url && { url: fields.url }),
  }
  const changed = Object.keys(changes).length > 0
  const show = (next: typeof view) => {
    setView(next)
    setError('')
  }
  useCloseGuard(dialog, {
    unsaved: changed,
    back: view === 'replace' ? () => show('form') : undefined,
  })

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!changed) return
    if (!name) return setError(NO_NAME)
    const saved = await attempt(
      { action: 'update-webhook', id: hook.id, ...changes },
      dialog,
      setError
    )
    if (!saved) return
    toast({ title: 'Webhook saved' })
    void refresh()
    dialog.close()
  }

  async function replace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const result = await attempt<{ secret?: string }>(
      { action: 'rotate-webhook-secret', id: hook.id },
      dialog,
      setError
    )
    if (!result) return
    void refresh()
    if (!result.secret) return dialog.close()
    dialog.onSecret()
    setSecret(result.secret)
  }

  async function remove() {
    const deleted = await attempt(
      { action: 'delete-webhook', id: hook.id },
      dialog,
      setError
    )
    if (!deleted) return
    toast({ title: 'Webhook deleted' })
    void refresh()
    dialog.closeTo(onDeleted)
  }

  if (secret)
    return (
      <SecretStep
        secret={{ kind: 'webhook', value: secret }}
        onDone={dialog.close}
      />
    )

  if (view === 'replace')
    return (
      <>
        <DialogHeader className="shrink-0">
          <DialogTitle>Replace secret</DialogTitle>
          <DialogDescription>
            Flare starts signing events with the new secret immediately. Update
            your receiver or it will reject them.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={replace} className="flex min-h-0 flex-1 flex-col">
          <div className={formDialogBodyClassName}>
            <FormError error={error} />
          </div>
          <DialogFooter className={formDialogFooterClassName}>
            <Button
              type="button"
              variant="outline"
              disabled={dialog.busy}
              onClick={() => show('form')}
            >
              Back
            </Button>
            <Button type="submit" disabled={dialog.busy}>
              {dialog.busy ? 'Replacing…' : 'Replace secret'}
            </Button>
          </DialogFooter>
        </form>
      </>
    )

  return (
    <>
      <DialogHeader className="shrink-0">
        <DialogTitle>Edit webhook</DialogTitle>
        <DialogDescription>
          The signing secret stays the same.
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={save} noValidate className="flex min-h-0 flex-1 flex-col">
        <div ref={scrollFadeRef} className={formDialogBodyClassName}>
          <WebhookFields
            {...fields}
            onChange={(next) => {
              setFields((current) => ({ ...current, ...next }))
              setError('')
            }}
            disabled={dialog.busy}
          />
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
                  disabled={dialog.busy}
                >
                  Delete
                </Button>
              }
              confirmLabel="Delete"
              destructive
              title={`Delete ${hook.name}?`}
              description="This stops deliveries and deletes the webhook’s history."
              onConfirm={() => void remove()}
            />
            <Button
              type="button"
              variant="outline"
              disabled={dialog.busy}
              onClick={() => show('replace')}
            >
              Replace secret
            </Button>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:flex">
            <Button
              type="button"
              variant="outline"
              disabled={dialog.busy}
              onClick={dialog.close}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={dialog.busy || !changed}>
              {dialog.busy ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </DialogFooter>
      </form>
    </>
  )
}
