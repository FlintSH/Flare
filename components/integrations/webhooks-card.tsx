import { type FormEvent, useId, useRef, useState } from 'react'

import { Send } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

import { WEBHOOK_URL_MAX_LENGTH } from '@/lib/integrations/limits'

import { useNewIntent } from '@/hooks/use-new-intent'
import { toast } from '@/hooks/use-toast'

import { ActionCardHeader, AddTrigger } from './action-card-header'
import {
  type Refresh,
  type Run,
  runInDialog,
  sendCommand,
  useRun,
} from './commands'
import { NO_NAME, NameField } from './connection-fields'
import { EditActions, SubmitActions } from './dialog-actions'
import { DialogStep } from './dialog-step'
import { RowButton, RowText, rowClassName } from './row-parts'
import { type DialogState, SecretDialog, useCloseGuard } from './secret-dialog'
import { SecretStep } from './secret-step'
import type { Hook, Snapshot } from './types'

const SAVE_FAILED = 'Couldn’t save the webhook. Try again.'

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

export function WebhooksCard({
  data,
  refresh,
}: {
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
      {(dialog) => <WebhookForm dialog={dialog} refresh={refresh} />}
    </SecretDialog>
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
          <WebhookForm
            dialog={dialog}
            refresh={refresh}
            edit={{ hook, onDeleted }}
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

/** A new webhook starts empty. An edit compares the draft with the latest row. */
function WebhookForm({
  dialog,
  refresh,
  edit,
}: {
  dialog: DialogState
  refresh: Refresh
  edit?: { hook: Hook; onDeleted: () => void }
}) {
  const original = edit?.hook ?? { name: '', url: '' }
  const [fields, setFields] = useState({
    name: original.name,
    url: original.url,
  })
  const [view, setView] = useState<'form' | 'replace'>('form')
  const [error, setError] = useState('')
  const [secret, setSecret] = useState('')

  const name = fields.name.trim()
  const changes = {
    ...(name && name !== original.name && { name }),
    ...(fields.url !== original.url && { url: fields.url }),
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

  // Creating and replacing both end on a signing secret shown once.
  async function issueSecret(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!edit && !name) return setError(NO_NAME)
    await runInDialog(dialog, setError, async () => {
      const result = await sendCommand<{ secret: string }>(
        edit
          ? { action: 'rotate-webhook-secret', id: edit.hook.id }
          : { action: 'create-webhook', ...fields },
        SAVE_FAILED
      )
      void refresh()
      dialog.onSecret()
      setSecret(result.secret)
    })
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
      <DialogStep
        title="Replace secret"
        description="Flare starts signing events with the new secret immediately. Update your receiver or it will reject them."
        onSubmit={issueSecret}
        error={error}
        footer={
          <SubmitActions dialog={dialog} onBack={() => show('form')}>
            {dialog.busy ? 'Replacing…' : 'Replace secret'}
          </SubmitActions>
        }
      />
    )

  const inputs = (
    <WebhookFields
      {...fields}
      onChange={(next) => {
        setFields((current) => ({ ...current, ...next }))
        setError('')
      }}
      disabled={dialog.busy}
    />
  )

  if (!edit)
    return (
      <DialogStep
        title="New webhook"
        description="You’ll see the signing secret only once."
        onSubmit={issueSecret}
        error={error}
        footer={
          <SubmitActions dialog={dialog}>
            {dialog.busy ? 'Creating…' : 'Create webhook'}
          </SubmitActions>
        }
      >
        {inputs}
      </DialogStep>
    )

  const { hook, onDeleted } = edit
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!changed) return
    if (!name) return setError(NO_NAME)
    await runInDialog(dialog, setError, async () => {
      await sendCommand(
        { action: 'update-webhook', id: hook.id, ...changes },
        SAVE_FAILED
      )
      toast({ title: 'Webhook saved' })
      void refresh()
      dialog.close()
    })
  }

  const remove = () =>
    runInDialog(dialog, setError, async () => {
      await sendCommand({ action: 'delete-webhook', id: hook.id }, SAVE_FAILED)
      toast({ title: 'Webhook deleted' })
      void refresh()
      dialog.closeTo(onDeleted)
    })

  return (
    <DialogStep
      title="Edit webhook"
      description="The signing secret stays the same."
      onSubmit={save}
      error={error}
      footerClassName="sm:justify-between"
      footer={
        <EditActions
          dialog={dialog}
          canSave={changed}
          name={hook.name}
          removalDescription="This stops deliveries and deletes the webhook’s history."
          onDelete={() => void remove()}
          renewLabel="Replace secret"
          onRenew={() => show('replace')}
        />
      }
    >
      {inputs}
    </DialogStep>
  )
}
