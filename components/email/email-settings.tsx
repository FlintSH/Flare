import { type ReactNode, useCallback, useEffect, useId, useState } from 'react'

import { deepEqual } from 'fast-equals'
import { ArrowRight, CheckCircle2, Loader2, Save } from 'lucide-react'

import { ErrorAlert } from '@/components/shared/error-alert'
import { FormError } from '@/components/shared/form-error'
import {
  colorSwatchClassName,
  numberFieldClassName,
} from '@/components/shared/form-styles'
import { SaveBar } from '@/components/shared/save-bar'
import {
  SetupActions,
  setupPrimaryActionClassName,
  setupSecondaryActionClassName,
} from '@/components/shared/setup-actions'
import { SetupOption } from '@/components/shared/setup-option'
import { SwitchRow } from '@/components/shared/switch-row'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { RadioGroup } from '@/components/ui/radio-group'
import { Textarea } from '@/components/ui/textarea'

import { apiRequest, errorMessage } from '@/lib/client/request'
import type { EmailConfig } from '@/lib/email/schema'
import { cn } from '@/lib/utils'
import { type PathTo, readPath, withValue } from '@/lib/utils/path'
import { countOf } from '@/lib/utils/text'

import { useFormRequest } from '@/hooks/use-form-request'

interface SettingsResponse {
  config: EmailConfig
  passwordConfigured: boolean
  managedFields: string[]
  diagnostics?: EmailDiagnostics
}

interface EmailDiagnostics {
  state: 'disabled' | 'configured' | 'working' | 'degraded'
  counts: { pending: number; processing: number; sent: number; failed: number }
  recent: {
    id: string
    purpose: string
    recipient: string
    status: string
    attempts: number
    createdAt: string
    lastError: string | null
  }[]
}

interface EmailSettingsProps {
  setup?: boolean
  onComplete?: (config: EmailConfig) => void
  /** Setup only: leave email for later from the step's footer. */
  onSkip?: () => void
}

const OPTIONAL = ' (optional)'

/** "Reply-to address (optional)" with the suffix muted, as in every form. */
function fieldLabel(label: string) {
  if (!label.endsWith(OPTIONAL)) return label
  return (
    <>
      {label.slice(0, -OPTIONAL.length)}{' '}
      <span className="font-normal text-muted-foreground">(optional)</span>
    </>
  )
}

type Impact = { unverifiedUsers: number; affectedUsers: number }
type FieldValue = string | number | boolean
type FieldPath<Value = FieldValue> = PathTo<EmailConfig, Value>

type SettingsRead = { settings: SettingsResponse } | { error: string }

async function readSettings(): Promise<SettingsRead> {
  try {
    return {
      settings: await apiRequest<SettingsResponse>('/api/settings/email'),
    }
  } catch (error) {
    return {
      error: errorMessage(error, 'Couldn’t load email settings.'),
    }
  }
}

/** Tests the settings as they stand; returns what to tell the person. */
async function testEmail(body: {
  config: EmailConfig
  clearPassword: boolean
  action: 'connection' | 'send'
  recipient?: string
}) {
  const result = await apiRequest<{ message?: string }>(
    '/api/settings/email/test',
    { body }
  )
  return (
    result.message ||
    (body.action === 'connection'
      ? 'Connected successfully. Send a test email to check the sender address and delivery.'
      : 'Test email submitted. Check your inbox and spam folder.')
  )
}

/**
 * Email on with recovery, and verification of new users or none, leaving
 * alone whatever the environment manages.
 */
function withPreset(
  config: EmailConfig,
  managed: (path: string) => boolean,
  verification: boolean
) {
  let next = config
  if (!managed('enabled')) next = withValue(next, 'enabled', true)
  if (!managed('recovery.enabled'))
    next = withValue(next, 'recovery.enabled', true)
  if (!managed('verification.mode'))
    next = withValue(
      next,
      'verification.mode',
      verification ? 'new_users' : 'off'
    )
  return next
}

function presetFor(config: EmailConfig) {
  if (!config.enabled || !config.recovery.enabled) return ''
  if (config.verification.mode === 'off') return 'recovery'
  if (config.verification.mode === 'new_users') return 'verify'
  return ''
}

/** The accounts a policy affects, or null when they couldn't be counted. */
function countImpact(config: EmailConfig): Promise<Impact | null> {
  return apiRequest<Impact>('/api/settings/email/impact', {
    body: { config },
  }).catch(() => null)
}

/**
 * How many accounts requiring verification of everyone would affect, for the
 * settings as they stand. Read again shortly after they change; a count or
 * an Apply choice made for other settings never carries over.
 */
function usePolicyImpact(config: EmailConfig | null) {
  const [counted, setCounted] = useState<{
    config: EmailConfig
    impact: Impact | null
  } | null>(null)
  const [applied, setApplied] = useState<EmailConfig | null>(null)

  useEffect(() => {
    if (config?.verification.mode !== 'all_users') return
    let active = true
    const timer = setTimeout(async () => {
      const impact = await countImpact(config)
      if (active) setCounted({ config, impact })
    }, 300)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [config])

  return {
    // Undefined while the current draft is being checked, null after a failed check.
    impact: counted?.config === config ? counted?.impact : undefined,
    recount: async () => {
      if (!config) return
      const impact = await countImpact(config)
      setCounted({ config, impact })
      return impact
    },
    applyToExisting: config !== null && applied === config,
    setApplyToExisting: (checked: boolean) =>
      setApplied(checked ? config : null),
  }
}

interface FieldOptions {
  type?: 'text' | 'url' | 'email' | 'number' | 'color' | 'password'
  hint?: string
  min?: number
  max?: number
  choices?: [string, string][]
}

interface FormState {
  id: string
  config: EmailConfig
  setup: boolean
  busy: string | null
  managed: (path: string) => boolean
  change: (path: FieldPath, value: FieldValue) => void
}

type FormKit = ReturnType<typeof formKit>

/** Bind the controls to this draft once, including environment-managed fields. */
function formKit(form: FormState) {
  const { id, config, busy, managed, change } = form
  const disabled = (path: FieldPath) => Boolean(busy) || managed(path)

  function note(path: FieldPath, hint?: string) {
    return (
      <>
        {hint && (
          <p className="text-pretty text-xs text-muted-foreground">{hint}</p>
        )}
        {managed(path) && (
          <p className="text-xs text-muted-foreground">
            Managed by environment
          </p>
        )}
      </>
    )
  }

  function field(
    path: FieldPath<string | number>,
    label: string,
    { type = 'text', hint, min, max, choices }: FieldOptions = {}
  ) {
    const fieldId = `${id}-${path}`
    const value = readPath(config, path)
    return (
      <div className="space-y-2">
        <Label htmlFor={fieldId}>{fieldLabel(label)}</Label>
        {choices ? (
          <NativeSelect
            id={fieldId}
            value={String(value)}
            disabled={disabled(path)}
            onChange={(event) => change(path, event.target.value)}
          >
            {choices.map(([value, title]) => (
              <option key={value} value={value}>
                {title}
              </option>
            ))}
          </NativeSelect>
        ) : (
          <Input
            id={fieldId}
            type={type}
            value={String(value ?? '')}
            onChange={(event) => {
              const next = event.target.value
              change(path, type === 'number' ? Number(next) : next)
            }}
            disabled={disabled(path)}
            min={min}
            max={max}
            inputMode={type === 'number' ? 'numeric' : undefined}
            autoComplete={type === 'password' ? 'new-password' : undefined}
            // Short numbers, and the colour swatch, take one compact width.
            className={cn(
              (type === 'number' || type === 'color') && numberFieldClassName,
              type === 'color' && 'cursor-pointer p-1.5',
              type === 'color' && colorSwatchClassName
            )}
          />
        )}
        {note(path, hint)}
      </div>
    )
  }

  function toggle(path: FieldPath<boolean>, label: string, hint?: string) {
    return (
      <SwitchRow
        id={`${id}-${path}`}
        label={label}
        hint={hint}
        checked={Boolean(readPath(config, path))}
        onCheckedChange={(value) => change(path, value)}
        disabled={disabled(path)}
      >
        {note(path)}
      </SwitchRow>
    )
  }

  return { ...form, disabled, field, toggle, note }
}

/** Loading, or why the settings could not be loaded. */
function SettingsStatus({
  error,
  onRetry,
  onSkip,
}: {
  error: string
  onRetry: () => void
  /** Setup only: setup can always move on, even when the settings can't be loaded. */
  onSkip?: () => void
}) {
  const status = (
    <Card>
      <CardContent className="py-6" aria-live="polite">
        {error ? (
          <>
            <p className="text-destructive">{error}</p>
            <Button className="mt-3" variant="outline" onClick={onRetry}>
              Try again
            </Button>
          </>
        ) : (
          'Loading email settings…'
        )}
      </CardContent>
    </Card>
  )
  if (!onSkip) return status
  return (
    <div className="space-y-5">
      {status}
      <SetupActions>
        <Button
          type="button"
          variant="outline"
          onClick={onSkip}
          className={setupSecondaryActionClassName}
        >
          Set up email later
        </Button>
      </SetupActions>
    </div>
  )
}

function startsRequiringVerification(config: EmailConfig, saved: EmailConfig) {
  return (
    config.enabled &&
    config.verification.mode === 'all_users' &&
    (!saved.enabled || saved.verification.mode !== 'all_users')
  )
}

export function EmailSettings({
  setup = false,
  onComplete,
  onSkip,
}: EmailSettingsProps) {
  const id = useId()
  const [settings, setSettings] = useState<SettingsResponse | null>(null)
  const [config, setConfig] = useState<EmailConfig | null>(null)
  const [clearPassword, setClearPassword] = useState(false)
  const { impact, recount, applyToExisting, setApplyToExisting } =
    usePolicyImpact(config)
  const [recipient, setRecipient] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [feedbackLocation, setFeedbackLocation] = useState<'test' | 'save'>(
    'save'
  )

  const show = useCallback((read: SettingsRead) => {
    if ('settings' in read) {
      setSettings(read.settings)
      setConfig(read.settings.config)
      setError('')
    } else {
      setError(read.error)
    }
  }, [])
  const load = async () => show(await readSettings())

  useEffect(() => {
    void readSettings().then(show)
  }, [show])

  if (!config || !settings)
    return (
      <SettingsStatus
        error={error}
        onRetry={() => void load()}
        onSkip={setup ? onSkip : undefined}
      />
    )

  const managed = (path: string) =>
    settings.managedFields.some(
      (field) => field === path || path.startsWith(`${field}.`)
    )
  const kit = formKit({
    id,
    config,
    setup,
    busy,
    managed,
    change: (path, value) => {
      if (path === 'smtp.password' && value) setClearPassword(false)
      setConfig(withValue(config, path, value))
      setMessage('')
    },
  })
  const preset = (verification: boolean) => {
    setConfig(withPreset(config, managed, verification))
    setMessage('')
  }
  const dirty = clearPassword || !deepEqual(config, settings.config)

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    setFeedbackLocation('save')
    setBusy('save')
    setError('')
    setMessage('')
    try {
      const result = await apiRequest<SettingsResponse>('/api/settings/email', {
        method: 'PUT',
        body: { config, clearPassword, applyToExisting },
      })
      setSettings(result)
      setConfig(result.config)
      setClearPassword(false)
      setMessage('Email settings saved.')
      onComplete?.(result.config)
    } catch (error) {
      setError(errorMessage(error, 'Couldn’t save email settings.'))
    }
    setBusy(null)
  }

  const test = async (action: 'connection' | 'send') => {
    setFeedbackLocation('test')
    if (action === 'send' && !recipient.trim()) {
      setError('Enter an address for the test email.')
      return
    }
    setBusy(action)
    setError('')
    setMessage('')
    try {
      setMessage(
        await testEmail({
          config,
          clearPassword,
          action,
          ...(action === 'send' ? { recipient: recipient.trim() } : {}),
        })
      )
    } catch (error) {
      setError(errorMessage(error, 'Email test failed.'))
    }
    setBusy(null)
  }

  const refreshImpact = async () => {
    if ((await recount()) === null)
      setError('Couldn’t refresh the affected-user count.')
  }

  const enablingAll = startsRequiringVerification(config, settings.config)
  const blocked = enablingAll && (!applyToExisting || !impact)

  return (
    <form className="space-y-5" onSubmit={save}>
      {setup && onSkip && (
        <Button
          type="button"
          variant="link"
          className="h-auto p-0"
          disabled={Boolean(busy)}
          onClick={onSkip}
        >
          Skip for now
          <ArrowRight />
        </Button>
      )}
      <FeaturesCard kit={kit} onPreset={preset} />
      <ProviderCard
        kit={kit}
        passwordConfigured={settings.passwordConfigured}
        clearPassword={clearPassword}
        onClearPasswordChange={(checked) => {
          setClearPassword(checked)
          if (checked) kit.change('smtp.password', '')
        }}
        recipient={recipient}
        onRecipientChange={setRecipient}
        onTest={(action) => void test(action)}
        feedback={
          feedbackLocation === 'test' && (
            <TestFeedback error={error} message={message} />
          )
        }
      />
      {/* In setup, only to confirm a policy the environment sets for all users. */}
      {(!setup || enablingAll) && (
        <AccountFeaturesCard
          kit={kit}
          impact={impact}
          onRefreshImpact={() => void refreshImpact()}
          enablingAll={enablingAll}
          applyToExisting={applyToExisting}
          onApplyToExistingChange={setApplyToExisting}
        />
      )}
      <AdvancedSettings kit={kit} />
      {feedbackLocation === 'save' && (
        <SaveFeedback error={error} message={message} />
      )}
      {setup ? (
        <SetupFooter busy={busy} blocked={blocked} onSkip={onSkip} />
      ) : (
        <EditorFooter
          dirty={dirty}
          busy={busy}
          blocked={blocked}
          onDiscard={() => {
            setConfig(structuredClone(settings.config))
            setClearPassword(false)
            setError('')
            setMessage('')
          }}
          diagnostics={settings.diagnostics}
          onRefreshDiagnostics={async () => {
            const result = await apiRequest<SettingsResponse>(
              '/api/settings/email',
              { fallback: 'Couldn’t refresh delivery status.' }
            )
            setSettings((current) =>
              current ? { ...current, diagnostics: result.diagnostics } : result
            )
          }}
        />
      )}
    </form>
  )
}

/** The save bar and, below it, delivery status, outside setup. */
function EditorFooter({
  dirty,
  busy,
  blocked,
  onDiscard,
  diagnostics,
  onRefreshDiagnostics,
}: {
  dirty: boolean
  busy: string | null
  blocked: boolean
  onDiscard: () => void
  diagnostics?: EmailDiagnostics
  onRefreshDiagnostics: () => Promise<void>
}) {
  return (
    <>
      {/* The save bar every editor shares. It saves the settings above;
              delivery status below is read-only. */}
      <SaveBar
        tone={dirty ? 'unsaved' : 'saved'}
        title={dirty ? 'Unsaved changes' : 'All changes saved'}
        description="Email settings save separately."
      >
        <Button
          type="button"
          variant="outline"
          disabled={Boolean(busy) || !dirty}
          onClick={onDiscard}
        >
          Discard
        </Button>
        <Button type="submit" disabled={Boolean(busy) || !dirty || blocked}>
          {busy === 'save' ? <Loader2 className="animate-spin" /> : <Save />}
          {busy === 'save' ? 'Saving…' : 'Save email settings'}
        </Button>
      </SaveBar>
      {diagnostics && (
        <DeliveryStatus
          diagnostics={diagnostics}
          onRefresh={onRefreshDiagnostics}
        />
      )}
    </>
  )
}

function TestFeedback({ error, message }: { error: string; message: string }) {
  return (
    <div aria-live="polite">
      <FormError error={error} />
      {message && <p className="text-sm">{message}</p>}
    </div>
  )
}

function SaveFeedback({ error, message }: { error: string; message: string }) {
  return (
    <div aria-live="polite" className="space-y-2">
      <ErrorAlert error={error} />
      {message && (
        <Alert variant="success" role="status">
          <CheckCircle2 />
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      )}
    </div>
  )
}

function SetupFooter({
  busy,
  blocked,
  onSkip,
}: {
  busy: string | null
  blocked: boolean
  onSkip?: () => void
}) {
  return (
    <SetupActions>
      {onSkip && (
        <Button
          type="button"
          variant="outline"
          disabled={Boolean(busy)}
          onClick={onSkip}
          className={setupSecondaryActionClassName}
        >
          Set up email later
        </Button>
      )}
      <Button
        type="submit"
        disabled={Boolean(busy) || blocked}
        className={setupPrimaryActionClassName}
      >
        {busy === 'save' ? (
          <>
            <Loader2 className="animate-spin" />
            Saving…
          </>
        ) : (
          <>
            Save and continue
            <ArrowRight />
          </>
        )}
      </Button>
    </SetupActions>
  )
}

function FeaturesCard({
  kit,
  onPreset,
}: {
  kit: FormKit
  onPreset: (verification: boolean) => void
}) {
  const { id, config, setup, busy, toggle } = kit
  const activePreset = presetFor(config)
  return (
    <Card>
      {/* Setup heads the step with what email is for. */}
      {setup ? null : (
        <CardHeader>
          <CardTitle>Email delivery</CardTitle>
        </CardHeader>
      )}
      <CardContent className={setup ? 'space-y-5 pt-4 sm:pt-6' : 'space-y-5'}>
        {setup && (
          // The option cards every setup step uses. Choosing one turns
          // email on with that policy; neither is chosen while email is off.
          <RadioGroup
            value={activePreset}
            onValueChange={(value) => onPreset(value === 'verify')}
            disabled={Boolean(busy)}
            aria-label="Email features"
            className="gap-3 sm:grid-cols-2"
          >
            <SetupOption
              id={`${id}-preset-recovery`}
              value="recovery"
              selected={activePreset === 'recovery'}
              title="Password recovery only"
              description="Verifying an address stays optional."
            />
            <SetupOption
              id={`${id}-preset-verify`}
              value="verify"
              selected={activePreset === 'verify'}
              title="Recovery + verify new users"
              description="Also ask new accounts to confirm their address before they use Flare."
            />
          </RadioGroup>
        )}
        {toggle(
          'enabled',
          'Enable email',
          !setup && config.verification.mode === 'off'
            ? 'Email verification stays off.'
            : undefined
        )}
        {!config.enabled && (
          <p className="max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground">
            You can test these settings before enabling email.
          </p>
        )}
        {setup && config.enabled && (
          <p className="max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground">
            {config.verification.mode === 'new_users'
              ? 'New users will confirm their address before using Flare. Your administrator account keeps access.'
              : 'Users can sign in as usual. Email recovery becomes available after they confirm their address.'}{' '}
            After saving, you can verify your own address.
          </p>
        )}
      </CardContent>
    </Card>
  )
}

function ProviderCard({
  kit,
  passwordConfigured,
  clearPassword,
  onClearPasswordChange,
  recipient,
  onRecipientChange,
  onTest,
  feedback,
}: {
  kit: FormKit
  passwordConfigured: boolean
  clearPassword: boolean
  onClearPasswordChange: (checked: boolean) => void
  recipient: string
  onRecipientChange: (recipient: string) => void
  onTest: (action: 'connection' | 'send') => void
  feedback: ReactNode
}) {
  const { setup, busy, field, toggle } = kit
  return (
    <Card>
      <CardHeader>
        <CardTitle as={setup ? 'h2' : 'h3'}>Mail provider</CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          {field('smtp.host', 'SMTP host', {
            hint: 'For example, smtp.example.com',
          })}
          {field('smtp.port', 'Port', {
            type: 'number',
            hint: 'Usually 587 for STARTTLS or 465 for TLS.',
            min: 1,
            max: 65535,
          })}
          {field('smtp.security', 'Connection security', {
            choices: [
              ['starttls', 'STARTTLS (required)'],
              ['tls', 'TLS'],
              ['none', 'Unencrypted local relay'],
            ],
            hint: 'Use an encrypted connection for an external mail provider.',
          })}
          {field('publicUrl', 'Public Flare URL', {
            type: 'url',
            hint: 'Email links use this address, e.g. https://files.example.com.',
          })}
        </div>
        {toggle(
          'smtp.authentication',
          'SMTP authentication',
          'Turn off only if Flare can send mail without signing in.'
        )}
        {kit.config.smtp.authentication && (
          <div className="grid gap-4 sm:grid-cols-2">
            {field('smtp.username', 'SMTP username')}
            {field(
              'smtp.password',
              passwordConfigured ? 'Replace SMTP password' : 'SMTP password',
              {
                type: 'password',
                hint: passwordConfigured
                  ? 'A password is saved. Leave blank to keep it.'
                  : 'Some providers need an app password here.',
              }
            )}
          </div>
        )}
        {passwordConfigured && !kit.managed('smtp.password') && (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={clearPassword}
              disabled={Boolean(busy)}
              onChange={(event) => onClearPasswordChange(event.target.checked)}
            />
            Remove the saved SMTP password when saving
          </label>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          {field('fromName', 'Sender name')}
          {field('fromAddress', 'Sender email address', {
            type: 'email',
            hint: 'Use a sender address your provider allows.',
          })}
          {field('replyTo', 'Reply-to address (optional)', { type: 'email' })}
        </div>
        <div className="space-y-4 rounded-xl border bg-muted/30 p-4">
          <div className="space-y-1">
            <p className="text-sm font-semibold">Check your connection</p>
            <p className="max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground">
              Test the connection first, then send a test email. Neither test
              saves changes.
            </p>
          </div>
          <div className="flex flex-col gap-3 sm:flex-row">
            <Input
              aria-label="Test email recipient"
              type="email"
              placeholder="you@example.com"
              value={recipient}
              onChange={(event) => onRecipientChange(event.target.value)}
              disabled={Boolean(busy)}
            />
            <Button
              type="button"
              variant="outline"
              onClick={() => onTest('connection')}
              disabled={Boolean(busy)}
            >
              {busy === 'connection' ? 'Connecting…' : 'Test connection'}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => onTest('send')}
              disabled={Boolean(busy) || !recipient.trim()}
            >
              {busy === 'send' ? 'Sending…' : 'Send test email'}
            </Button>
          </div>
          {feedback}
        </div>
      </CardContent>
    </Card>
  )
}

function AccountFeaturesCard({
  kit,
  impact,
  onRefreshImpact,
  enablingAll,
  applyToExisting,
  onApplyToExistingChange,
}: {
  kit: FormKit
  impact: Impact | null | undefined
  onRefreshImpact: () => void
  enablingAll: boolean
  applyToExisting: boolean
  onApplyToExistingChange: (checked: boolean) => void
}) {
  const { config, field, toggle } = kit
  const busy = Boolean(kit.busy)
  return (
    <Card>
      <CardHeader>
        <CardTitle>Account features</CardTitle>
        <CardDescription>
          Choose who must verify their email and how users recover access.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {toggle(
          'recovery.enabled',
          'Email password recovery',
          'Requires a confirmed address. Users can confirm theirs in Profile.'
        )}
        {field('verification.mode', 'Require email verification', {
          choices: [
            ['off', 'Off'],
            ['optional', 'Optional'],
            ['new_users', 'Required for new users only'],
            ['all_users', 'Required for all users'],
          ],
        })}
        {config.verification.mode === 'new_users' && (
          <p className="max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground">
            Accounts created before this policy is enabled keep access. They can
            verify from their profile when ready.
          </p>
        )}
        {config.verification.mode === 'all_users' && (
          <div className="space-y-3 rounded-xl border bg-muted/30 p-4">
            {config.verification.graceEndsAt && (
              <p className="max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground">
                The current grace period ends{' '}
                {new Date(config.verification.graceEndsAt).toLocaleString()}.
              </p>
            )}
            <p role="status" className="text-sm tabular-nums">
              {impact === undefined
                ? 'Checking how many users this affects…'
                : impact === null
                  ? 'Count unavailable. Choose Refresh affected-user count to try again.'
                  : `Unverified accounts: ${impact.unverifiedUsers.toLocaleString('en-US')} · Affected by this policy: ${impact.affectedUsers.toLocaleString('en-US')}`}
            </p>
            {field(
              'verification.graceDays',
              'Grace period for existing users (days)',
              {
                type: 'number',
                hint: 'Users keep access during the grace period while they verify.',
                min: 0,
                max: 90,
              }
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={onRefreshImpact}
            >
              Refresh affected-user count
            </Button>
            {enablingAll && (
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={applyToExisting}
                  disabled={busy || !impact}
                  onChange={(event) =>
                    onApplyToExistingChange(event.target.checked)
                  }
                />
                Apply this requirement to existing users. I have reviewed the
                affected-user count and grace period.
              </label>
            )}
          </div>
        )}
        {toggle(
          'changes.enabled',
          'Allow email address changes',
          'The address changes only after confirmation.'
        )}
        {toggle(
          'changes.requireOldEmail',
          'Confirm email changes from the old address'
        )}
      </CardContent>
    </Card>
  )
}

function AdvancedSettings({ kit }: { kit: FormKit }) {
  const { id, config, field, toggle, note } = kit
  return (
    <details className="rounded-xl border bg-card">
      <summary className="cursor-pointer rounded-xl px-6 py-5 text-lg font-semibold tracking-tight">
        Advanced email settings
      </summary>
      <div className="space-y-7 border-t p-6">
        <section className="space-y-4">
          <h3 className="font-medium">Security and account policy</h3>
          <div className="grid gap-4 sm:grid-cols-2">
            {field(
              'verification.adminCreated',
              'Accounts created by administrators',
              {
                choices: [
                  ['inherit', 'Follow the instance verification policy'],
                  ['exempt', 'Exempt from required verification'],
                ],
                hint: 'Exempt users keep access. Their email stays unverified.',
              }
            )}
          </div>
          {toggle(
            'verification.trustOidc',
            'Accept verified addresses from SSO',
            'Trust addresses the provider confirms. Matching addresses never link accounts.'
          )}
          {toggle(
            'recovery.rotateUploadToken',
            'Rotate upload tokens after a password reset',
            'Replaces the account upload token that older setups use. Connections keep working.'
          )}
        </section>
        <section className="space-y-4">
          <h3 className="font-medium">Delivery</h3>
          <div className="grid gap-4 sm:grid-cols-2">
            {field('limits.dailyLimit', 'Maximum messages per day', {
              type: 'number',
              min: 1,
              max: 100000,
            })}
          </div>
          <div className="space-y-2">
            <Label htmlFor={`${id}-ca`}>
              {fieldLabel('Custom certificate authority (optional)')}
            </Label>
            <Textarea
              id={`${id}-ca`}
              className="min-h-24 font-mono"
              value={config.smtp.ca}
              disabled={kit.disabled('smtp.ca')}
              onChange={(event) => kit.change('smtp.ca', event.target.value)}
              placeholder="PEM certificate for your internal mail server"
            />
            {note(
              'smtp.ca',
              'Certificate validation stays enabled. Leave blank to use system certificates.'
            )}
          </div>
        </section>
        <section className="space-y-4">
          <h3 className="font-medium">Email appearance</h3>
          <p className="max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground">
            Text is escaped, and Flare adds the security links.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            {field('branding.instanceName', 'Instance name')}
            {field('branding.logoUrl', 'Logo URL (optional)', { type: 'url' })}
            {field('branding.accentColor', 'Accent color', { type: 'color' })}
            {field('branding.supportAddress', 'Support email (optional)', {
              type: 'email',
            })}
            {field('branding.subjectPrefix', 'Subject prefix (optional)')}
            {field('branding.verificationSubject', 'Verification subject')}
            {field('branding.resetSubject', 'Password reset subject')}
            {field('branding.changeSubject', 'Email change subject')}
            {field('branding.introText', 'Introduction (optional)')}
            {field('branding.footer', 'Footer text (optional)')}
          </div>
        </section>
      </div>
    </details>
  )
}

function DeliveryStatus({
  diagnostics,
  onRefresh,
}: {
  diagnostics: EmailDiagnostics
  onRefresh: () => Promise<void>
}) {
  const { busy, error, message, setMessage, run } = useFormRequest()
  const refresh = (retryId?: string) =>
    run(async () => {
      if (retryId) {
        const result = await apiRequest<{ message: string }>(
          '/api/settings/email/retry',
          { body: { id: retryId } }
        )
        setMessage(result.message)
      }
      await onRefresh()
    })
  const labels = {
    disabled: 'Email disabled',
    configured: 'Configured',
    working: 'Delivery active',
    degraded: 'Delivery needs attention',
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Delivery status</CardTitle>
        <CardDescription>
          {labels[diagnostics.state]}. Sent means the server accepted the
          message. Inbox delivery may take longer.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {Object.entries(diagnostics.counts).map(([key, value]) => (
            <div key={key}>
              <dt className="text-sm capitalize text-muted-foreground">
                {key}
              </dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums">
                {value}
              </dd>
            </div>
          ))}
        </dl>
        {diagnostics.recent.length > 0 && (
          <div className="space-y-3">
            <h4 className="text-sm font-semibold">Recent messages</h4>
            {diagnostics.recent.map((entry) => (
              <div
                key={entry.id}
                className="space-y-2 rounded-lg border p-3 text-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="break-all">
                    {entry.recipient}{' '}
                    <span className="text-muted-foreground">
                      · {entry.purpose.replaceAll('_', ' ')}
                    </span>
                  </p>
                  <span className="text-xs capitalize">
                    {entry.status.toLowerCase()}
                  </span>
                </div>
                <p className="text-xs tabular-nums text-muted-foreground">
                  {new Date(entry.createdAt).toLocaleString()} ·{' '}
                  {countOf(entry.attempts, 'delivery attempt')}
                </p>
                {entry.lastError && (
                  <p className="text-sm text-destructive [overflow-wrap:anywhere]">
                    {entry.lastError}
                  </p>
                )}
                {entry.status.toLowerCase() === 'failed' && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy || diagnostics.state === 'disabled'}
                    onClick={() => void refresh(entry.id)}
                  >
                    Retry delivery
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
        {/* The result sits beside the button, so the card ends at the
            button, like the other cards, until there is something to say. */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => void refresh()}
          >
            {busy ? 'Refreshing…' : 'Refresh delivery status'}
          </Button>
          <div aria-live="polite" className="min-w-0">
            {message && <p className="text-sm">{message}</p>}
            <FormError error={error} />
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
