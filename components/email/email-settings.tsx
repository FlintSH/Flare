'use client'

import { type ReactNode, useCallback, useEffect, useId, useState } from 'react'

import { deepEqual } from 'fast-equals'
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Loader2,
  Save,
} from 'lucide-react'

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
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'

import { apiRequest } from '@/lib/client/request'
import type { EmailConfig } from '@/lib/email/schema'
import { cn } from '@/lib/utils'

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
    sentAt: string | null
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

type SettingsRead = { settings: SettingsResponse } | { error: string }

async function readSettings(): Promise<SettingsRead> {
  try {
    return {
      settings: await apiRequest<SettingsResponse>('/api/settings/email'),
    }
  } catch (error) {
    return {
      error:
        error instanceof Error
          ? error.message
          : 'Unable to load email settings.',
    }
  }
}

function readPath(config: EmailConfig, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (value, key) => (value as Record<string, unknown>)[key],
      config
    )
}

/** A copy of `config` with the setting at `path` set to `value`. */
function withValue(config: EmailConfig, path: string, value: FieldValue) {
  const next = structuredClone(config)
  const keys = path.split('.')
  let target = next as unknown as Record<string, unknown>
  for (const key of keys.slice(0, -1))
    target = target[key] as Record<string, unknown>
  target[keys[keys.length - 1]] = value
  return next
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

/**
 * How many accounts requiring verification of everyone would affect, for the
 * settings as they stand. Read again shortly after they change; a count or
 * an Apply choice made for other settings never carries over.
 */
function usePolicyImpact(config: EmailConfig | null, clearPassword: boolean) {
  const [counted, setCounted] = useState<{
    config: EmailConfig | null
    clearPassword: boolean
    impact: Impact | null
  } | null>(null)
  const [applied, setApplied] = useState<{
    config: EmailConfig | null
    clearPassword: boolean
    checked: boolean
  } | null>(null)
  const current = (entry: {
    config: EmailConfig | null
    clearPassword: boolean
  }) => entry.config === config && entry.clearPassword === clearPassword

  useEffect(() => {
    if (config?.verification.mode !== 'all_users') return
    let active = true
    const timer = setTimeout(() => {
      apiRequest<Impact>('/api/settings/email/impact', {
        body: { config, clearPassword },
      })
        .then((result) => {
          if (active) setCounted({ config, clearPassword, impact: result })
        })
        .catch(() => {
          if (active) setCounted(null)
        })
    }, 300)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [config, clearPassword])

  return {
    impact: counted && current(counted) ? counted.impact : null,
    setImpact: (impact: Impact | null) =>
      setCounted({ config, clearPassword, impact }),
    applyToExisting: applied && current(applied) ? applied.checked : false,
    setApplyToExisting: (checked: boolean) =>
      setApplied({ config, clearPassword, checked }),
  }
}

/** What every setting control needs from the form. */
interface FormKit {
  id: string
  config: EmailConfig
  managed: (path: string) => boolean
  disabled: (path: string) => boolean
  change: (path: string, value: FieldValue) => void
}

function FieldNote({
  kit,
  path,
  hint,
}: {
  kit: FormKit
  path: string
  hint?: string
}) {
  return (
    <>
      {hint && (
        <p className="text-pretty text-xs text-muted-foreground">{hint}</p>
      )}
      {kit.managed(path) && (
        <p className="text-xs text-muted-foreground">Managed by environment</p>
      )}
    </>
  )
}

function Field({
  kit,
  path,
  label,
  type = 'text',
  hint,
  min,
  max,
}: {
  kit: FormKit
  path: string
  label: string
  type?: string
  hint?: string
  min?: number
  max?: number
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={`${kit.id}-${path}`}>{fieldLabel(label)}</Label>
      <Input
        id={`${kit.id}-${path}`}
        type={type}
        value={String(readPath(kit.config, path) ?? '')}
        onChange={(event) =>
          kit.change(
            path,
            type === 'number' ? Number(event.target.value) : event.target.value
          )
        }
        disabled={kit.disabled(path)}
        min={min}
        max={max}
        inputMode={type === 'number' ? 'numeric' : undefined}
        autoComplete={type === 'password' ? 'new-password' : undefined}
        // Short numbers, and the colour swatch, take one compact width.
        className={cn(
          type === 'number' && numberFieldClassName,
          type === 'color' &&
            cn(
              numberFieldClassName,
              'cursor-pointer p-1.5',
              colorSwatchClassName
            )
        )}
      />
      <FieldNote kit={kit} path={path} hint={hint} />
    </div>
  )
}

/** The switch row used across Settings: a 14px description, no inset box. */
function Toggle({
  kit,
  path,
  label,
  hint,
}: {
  kit: FormKit
  path: string
  label: string
  hint: string
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0 flex-1 space-y-0.5">
        <Label htmlFor={`${kit.id}-${path}`}>{label}</Label>
        <p className="text-pretty text-sm text-muted-foreground">{hint}</p>
        <FieldNote kit={kit} path={path} />
      </div>
      <Switch
        id={`${kit.id}-${path}`}
        checked={Boolean(readPath(kit.config, path))}
        onCheckedChange={(value) => kit.change(path, value)}
        disabled={kit.disabled(path)}
      />
    </div>
  )
}

function Choice({
  kit,
  path,
  label,
  options,
  hint,
}: {
  kit: FormKit
  path: string
  label: string
  options: [string, string][]
  hint?: string
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={`${kit.id}-${path}`}>{label}</Label>
      <NativeSelect
        id={`${kit.id}-${path}`}
        value={String(readPath(kit.config, path))}
        disabled={kit.disabled(path)}
        onChange={(event) => kit.change(path, event.target.value)}
      >
        {options.map(([value, title]) => (
          <option key={value} value={value}>
            {title}
          </option>
        ))}
      </NativeSelect>
      <FieldNote kit={kit} path={path} hint={hint} />
    </div>
  )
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

export function EmailSettings({
  setup = false,
  onComplete,
  onSkip,
}: EmailSettingsProps) {
  const id = useId()
  const [settings, setSettings] = useState<SettingsResponse | null>(null)
  const [config, setConfig] = useState<EmailConfig | null>(null)
  const [clearPassword, setClearPassword] = useState(false)
  const { impact, setImpact, applyToExisting, setApplyToExisting } =
    usePolicyImpact(config, clearPassword)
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
  const kit: FormKit = {
    id,
    config,
    managed,
    disabled: (path) => Boolean(busy) || managed(path),
    change: (path, value) => {
      if (path === 'smtp.password' && value) setClearPassword(false)
      setConfig(withValue(config, path, value))
      setMessage('')
    },
  }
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
      setApplyToExisting(false)
      setMessage('Email settings saved.')
      onComplete?.(result.config)
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'Unable to save email settings.'
      )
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
      setError(error instanceof Error ? error.message : 'Email test failed.')
    }
    setBusy(null)
  }

  const refreshImpact = async () => {
    try {
      setImpact(
        await apiRequest('/api/settings/email/impact', {
          body: { config, clearPassword },
        })
      )
    } catch {
      setError('Unable to refresh the affected-user count. Please try again.')
      setImpact(null)
    }
  }

  const enablingAll =
    config.enabled &&
    config.verification.mode === 'all_users' &&
    (!settings.config.enabled ||
      settings.config.verification.mode !== 'all_users')
  const blocked = enablingAll && (!applyToExisting || !impact)

  return (
    <form className="space-y-5" onSubmit={save}>
      <FeaturesCard
        kit={kit}
        setup={setup}
        busy={Boolean(busy)}
        onPreset={preset}
      />
      <ProviderCard
        kit={kit}
        passwordConfigured={settings.passwordConfigured}
        clearPassword={clearPassword}
        onClearPasswordChange={(checked) => {
          setClearPassword(checked)
          if (checked) kit.change('smtp.password', '')
        }}
        busy={busy}
        recipient={recipient}
        onRecipientChange={setRecipient}
        onTest={(action) => void test(action)}
        feedback={
          feedbackLocation === 'test' && (
            <TestFeedback error={error} message={message} />
          )
        }
      />
      {!setup && (
        <AccountFeaturesCard
          kit={kit}
          busy={Boolean(busy)}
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
            setApplyToExisting(false)
            setError('')
            setMessage('')
          }}
          diagnostics={settings.diagnostics}
          onRefreshDiagnostics={async () => {
            const result = await apiRequest<SettingsResponse>(
              '/api/settings/email'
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
        description="Email settings are saved separately from other instance settings."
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
          {busy === 'save' ? (
            <Loader2 className="animate-spin" aria-hidden="true" />
          ) : (
            <Save aria-hidden="true" />
          )}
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
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
      {message && <p className="text-sm">{message}</p>}
    </div>
  )
}

function SaveFeedback({ error, message }: { error: string; message: string }) {
  return (
    <div aria-live="polite" className="space-y-2">
      {error && (
        <Alert variant="destructive">
          <AlertCircle aria-hidden="true" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {message && (
        <Alert variant="success" role="status">
          <CheckCircle2 aria-hidden="true" />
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
            <Loader2 className="animate-spin" aria-hidden="true" />
            Saving…
          </>
        ) : (
          <>
            Save and continue
            <ArrowRight aria-hidden="true" />
          </>
        )}
      </Button>
    </SetupActions>
  )
}

function FeaturesCard({
  kit,
  setup,
  busy,
  onPreset,
}: {
  kit: FormKit
  setup: boolean
  busy: boolean
  onPreset: (verification: boolean) => void
}) {
  const { id, config } = kit
  const activePreset = presetFor(config)
  return (
    <Card>
      <CardHeader>
        {/* Settings already heads this section "Email". */}
        <CardTitle>
          {setup ? 'Add email to your instance' : 'Email delivery'}
        </CardTitle>
        <CardDescription>
          Connect your own mail provider for account recovery and email
          verification. You choose which features to enable.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {setup && (
          // The option cards every setup step uses. Choosing one turns
          // email on with that policy; neither is chosen while email is off.
          <RadioGroup
            value={activePreset}
            onValueChange={(value) => onPreset(value === 'verify')}
            disabled={busy}
            aria-label="Email features"
            className="gap-3 sm:grid-cols-2"
          >
            <SetupOption
              id={`${id}-preset-recovery`}
              value="recovery"
              selected={activePreset === 'recovery'}
              title="Password recovery only"
              description="Let people reset a forgotten password. Verifying an address stays optional."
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
        <Toggle
          kit={kit}
          path="enabled"
          label="Enable email"
          hint="Email is optional. Enabling delivery does not automatically require anyone to verify their address."
        />
        {!config.enabled && (
          <p className="text-pretty text-sm text-muted-foreground">
            Email is off. Users can continue signing in as before. Settings
            below can be prepared and tested before enabling email.
          </p>
        )}
        {setup && config.enabled && (
          <p className="text-pretty text-sm text-muted-foreground">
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
  busy,
  recipient,
  onRecipientChange,
  onTest,
  feedback,
}: {
  kit: FormKit
  passwordConfigured: boolean
  clearPassword: boolean
  onClearPasswordChange: (checked: boolean) => void
  busy: string | null
  recipient: string
  onRecipientChange: (recipient: string) => void
  onTest: (action: 'connection' | 'send') => void
  feedback: ReactNode
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Connect your mail provider</CardTitle>
        <CardDescription>
          Use the SMTP details supplied by your email provider or your own mail
          server.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            kit={kit}
            path="smtp.host"
            label="SMTP host"
            hint="For example, smtp.example.com"
          />
          <Field
            kit={kit}
            path="smtp.port"
            label="Port"
            type="number"
            hint="Usually 587 for STARTTLS or 465 for TLS."
            min={1}
            max={65535}
          />
          <Choice
            kit={kit}
            path="smtp.security"
            label="Connection security"
            options={[
              ['starttls', 'STARTTLS (required)'],
              ['tls', 'TLS'],
              ['none', 'Unencrypted local relay'],
            ]}
            hint="Use an encrypted connection for an external mail provider."
          />
          <Field
            kit={kit}
            path="publicUrl"
            label="Public Flare URL"
            type="url"
            hint="The address users open, such as https://files.example.com. Links in emails use this URL."
          />
        </div>
        <Toggle
          kit={kit}
          path="smtp.authentication"
          label="SMTP authentication"
          hint="Turn off only if your mail server accepts messages from Flare without a username and password."
        />
        {kit.config.smtp.authentication && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field kit={kit} path="smtp.username" label="SMTP username" />
            <Field
              kit={kit}
              path="smtp.password"
              label={
                passwordConfigured ? 'Replace SMTP password' : 'SMTP password'
              }
              type="password"
              hint={
                passwordConfigured
                  ? 'A password is saved. Leave blank to keep it.'
                  : 'Use the password or application password provided by your mail service.'
              }
            />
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
          <Field kit={kit} path="fromName" label="Sender name" />
          <Field
            kit={kit}
            path="fromAddress"
            label="Sender email address"
            type="email"
            hint="Use an address your provider permits you to send from."
          />
          <Field
            kit={kit}
            path="replyTo"
            label="Reply-to address (optional)"
            type="email"
          />
        </div>
        <div className="space-y-4 rounded-xl border bg-muted/30 p-4">
          <div className="space-y-1">
            <p className="text-sm font-medium">Check your connection</p>
            <p className="text-pretty text-sm text-muted-foreground">
              Tests use the details above without saving them. A successful
              connection confirms the server and credentials; the test email
              checks sending.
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
  busy,
  impact,
  onRefreshImpact,
  enablingAll,
  applyToExisting,
  onApplyToExistingChange,
}: {
  kit: FormKit
  busy: boolean
  impact: Impact | null
  onRefreshImpact: () => void
  enablingAll: boolean
  applyToExisting: boolean
  onApplyToExistingChange: (checked: boolean) => void
}) {
  const { config } = kit
  return (
    <Card>
      <CardHeader>
        <CardTitle>Account features</CardTitle>
        <CardDescription>
          Configure recovery and verification separately. Existing accounts keep
          access unless you explicitly include them.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <Toggle
          kit={kit}
          path="recovery.enabled"
          label="Email password recovery"
          hint="Let users who have confirmed their address reset a local password. Existing users first confirm their password and enroll their address from their profile."
        />
        <Choice
          kit={kit}
          path="verification.mode"
          label="Require email verification"
          options={[
            ['off', 'Off'],
            ['optional', 'Optional — users may verify'],
            ['new_users', 'Required for new users only'],
            ['all_users', 'Required for all users'],
          ]}
          hint="An exemption preserves access without claiming that an address has been verified."
        />
        {config.verification.mode === 'new_users' && (
          <p className="text-pretty text-sm text-muted-foreground">
            Accounts created before this policy is enabled keep access. They can
            verify from their profile when ready.
          </p>
        )}
        {config.verification.mode === 'all_users' && (
          <div className="space-y-3 rounded-xl border bg-muted/30 p-4">
            {config.verification.graceEndsAt && (
              <p className="text-pretty text-sm text-muted-foreground">
                The current grace period ends{' '}
                {/* react-doctor-disable-next-line react-doctor/no-locale-format-in-render -- the settings are fetched in the browser, so this never renders on the server */}
                {new Date(config.verification.graceEndsAt).toLocaleString()}.
              </p>
            )}
            <p className="text-sm">
              {impact
                ? `${impact.unverifiedUsers} users have not verified their address. ${impact.affectedUsers} users would be affected by applying this policy.`
                : 'The affected-user count is unavailable. Refresh the preview before applying this policy to existing users.'}
            </p>
            <Field
              kit={kit}
              path="verification.graceDays"
              label="Grace period for existing users (days)"
              type="number"
              hint="Users keep access during the grace period while they verify."
              min={0}
              max={90}
            />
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
        <Toggle
          kit={kit}
          path="changes.enabled"
          label="Allow email address changes"
          hint="Users confirm the new address before it replaces their current address."
        />
        <Toggle
          kit={kit}
          path="changes.requireOldEmail"
          label="Confirm email changes from the old address"
          hint="Require approval from the current address as well as confirmation of the new one."
        />
      </CardContent>
    </Card>
  )
}

function AdvancedSettings({ kit }: { kit: FormKit }) {
  const { id, config } = kit
  return (
    <details className="rounded-xl border bg-card">
      <summary className="cursor-pointer rounded-xl px-6 py-5 text-sm font-medium">
        Advanced email settings
      </summary>
      <div className="space-y-7 border-t p-6">
        <section className="space-y-4">
          <h3 className="font-medium">Security and account policy</h3>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              kit={kit}
              path="recovery.tokenMinutes"
              label="Reset link lifetime (minutes)"
              type="number"
              min={5}
              max={120}
            />
            <Field
              kit={kit}
              path="verification.tokenHours"
              label="Verification link lifetime (hours)"
              type="number"
              min={1}
              max={168}
            />
            <Choice
              kit={kit}
              path="verification.adminCreated"
              label="Accounts created by administrators"
              options={[
                ['inherit', 'Follow the instance verification policy'],
                ['exempt', 'Exempt from required verification'],
              ]}
            />
          </div>
          <Toggle
            kit={kit}
            path="verification.trustOidc"
            label="Accept verified addresses from SSO"
            hint="Trust the configured identity provider when it explicitly confirms email ownership. Matching an email never links accounts."
          />
          <Toggle
            kit={kit}
            path="recovery.rotateUploadToken"
            label="Rotate upload tokens after a password reset"
            hint="Invalidates upload tool credentials as well as existing sessions. Users will need to reconfigure their upload tools."
          />
        </section>
        <section className="space-y-4">
          <h3 className="font-medium">Sending limits</h3>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              kit={kit}
              path="limits.resendSeconds"
              label="Resend cooldown (seconds)"
              type="number"
              min={30}
              max={3600}
            />
            <Field
              kit={kit}
              path="limits.addressPerHour"
              label="Messages per address per hour"
              type="number"
              min={1}
              max={100}
            />
            <Field
              kit={kit}
              path="limits.ipPerHour"
              label="Requests per IP per hour"
              type="number"
              min={1}
              max={1000}
            />
            <Field
              kit={kit}
              path="limits.dailyLimit"
              label="Maximum messages per day"
              type="number"
              min={1}
              max={100000}
            />
          </div>
        </section>
        <section className="space-y-4">
          <h3 className="font-medium">Delivery</h3>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              kit={kit}
              path="delivery.maxAttempts"
              label="Maximum delivery attempts"
              type="number"
              min={1}
              max={10}
            />
            <Field
              kit={kit}
              path="delivery.retrySeconds"
              label="Initial retry delay (seconds)"
              type="number"
              min={10}
              max={3600}
            />
            <Field
              kit={kit}
              path="delivery.concurrency"
              label="Concurrent deliveries"
              type="number"
              min={1}
              max={10}
            />
            <Field
              kit={kit}
              path="delivery.retentionDays"
              label="Delivery history retention (days)"
              type="number"
              min={1}
              max={90}
            />
            <Field
              kit={kit}
              path="smtp.timeoutSeconds"
              label="SMTP timeout (seconds)"
              type="number"
              min={3}
              max={120}
            />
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
            <FieldNote
              kit={kit}
              path="smtp.ca"
              hint="Certificate validation stays enabled. Leave blank to use system certificates."
            />
          </div>
        </section>
        <section className="space-y-4">
          <h3 className="font-medium">Email appearance</h3>
          <p className="text-pretty text-sm text-muted-foreground">
            Customize the built-in templates. Text is escaped automatically, and
            security links are supplied by Flare.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              kit={kit}
              path="branding.instanceName"
              label="Instance name"
            />
            <Field
              kit={kit}
              path="branding.logoUrl"
              label="Logo URL (optional)"
              type="url"
            />
            <Field
              kit={kit}
              path="branding.accentColor"
              label="Accent color"
              type="color"
            />
            <Field
              kit={kit}
              path="branding.supportAddress"
              label="Support email (optional)"
              type="email"
            />
            <Field
              kit={kit}
              path="branding.subjectPrefix"
              label="Subject prefix (optional)"
            />
            <Field
              kit={kit}
              path="branding.verificationSubject"
              label="Verification subject"
            />
            <Field
              kit={kit}
              path="branding.resetSubject"
              label="Password reset subject"
            />
            <Field
              kit={kit}
              path="branding.changeSubject"
              label="Email change subject"
            />
            <Field
              kit={kit}
              path="branding.introText"
              label="Introduction (optional)"
            />
            <Field
              kit={kit}
              path="branding.footer"
              label="Footer text (optional)"
            />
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
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const refresh = async (retryId?: string) => {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      if (retryId) {
        const result = await apiRequest<{ message: string }>(
          '/api/settings/email/retry',
          { body: { id: retryId } }
        )
        setMessage(result.message)
      }
      await onRefresh()
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'Unable to refresh delivery status.'
      )
    }
    setBusy(false)
  }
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
          {labels[diagnostics.state]}. Sent messages have been accepted by your
          mail server; inbox delivery can take longer.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {Object.entries(diagnostics.counts).map(([key, value]) => (
            <div key={key}>
              <dt className="text-sm capitalize text-muted-foreground">
                {key}
              </dt>
              <dd className="mt-1 text-xl font-semibold">{value}</dd>
            </div>
          ))}
        </dl>
        {diagnostics.recent.length > 0 && (
          <div className="space-y-3">
            <h3 className="text-sm font-medium">Recent messages</h3>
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
                <p className="text-xs text-muted-foreground">
                  {/* react-doctor-disable-next-line react-doctor/no-locale-format-in-render -- the delivery history is fetched in the browser, so this never renders on the server */}
                  {new Date(entry.createdAt).toLocaleString()} ·{' '}
                  {entry.attempts} delivery attempts
                </p>
                {entry.lastError && (
                  <p className="text-xs text-destructive">{entry.lastError}</p>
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
            {error && (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
