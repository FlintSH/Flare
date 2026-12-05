'use client'

import {
  type CSSProperties,
  type FormEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'

import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  CheckCheck,
  Cloud,
  Folder,
  HardDrive,
  InfoIcon,
  KeyRound,
  type LucideIcon,
  Mail,
  MailCheck,
  Paintbrush,
  ShieldCheck,
  Sparkles,
  Users,
} from 'lucide-react'
import { signIn } from 'next-auth/react'

import { EmailSettings } from '@/components/email/email-settings'
import { DynamicBackground } from '@/components/layout/dynamic-background'
import { Icons } from '@/components/shared/icons'
import {
  SetupActions,
  setupPrimaryActionClassName,
  setupSecondaryActionClassName,
} from '@/components/shared/setup-actions'
import { SetupOption, SetupOptionIcon } from '@/components/shared/setup-option'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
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
import { RadioGroup } from '@/components/ui/radio-group'
import { Switch } from '@/components/ui/switch'

import { refusal } from '@/lib/client/request'
import type { EmailConfig } from '@/lib/email/schema'
import {
  SETUP_STEPS,
  type SetupResumeStep,
  type SetupStep,
  getSetupResumePath,
  getSetupSignInPath,
  isSetupResumeStep,
} from '@/lib/setup/navigation'
import {
  type SetupData,
  setupAdminSchema,
  setupSchema,
} from '@/lib/setup/schema'
import { storageSettingsSchema } from '@/lib/storage/settings'
import { ACCOUNT_PASSWORD_MIN_LENGTH } from '@/lib/users/account-policy'
import { cn } from '@/lib/utils'

import { useMarkSetupComplete } from '@/hooks/use-setup-status'

import { SetupAppearance } from './setup-appearance'

type StepDetails = {
  label: string
  detail: string
  title: string
  description: string
  icon: LucideIcon
  optional?: boolean
}

const stepDetails: Record<SetupStep, StepDetails> = {
  account: {
    label: 'Account',
    detail: 'Your administrator account',
    title: 'Your space starts with you.',
    description: 'Create the account you’ll use to manage your Flare instance.',
    icon: KeyRound,
  },
  storage: {
    label: 'Storage',
    detail: 'A home for your files',
    title: 'Give your files a home.',
    description:
      'Keep files on this server or connect storage you already use.',
    icon: HardDrive,
  },
  access: {
    label: 'Access',
    detail: 'Choose who can join',
    title: 'Just you, or your people.',
    description:
      'Decide whether others can create an account on your instance.',
    icon: Users,
  },
  appearance: {
    label: 'Appearance',
    detail: 'Make it feel like yours',
    title: 'A little more you.',
    description:
      'Give your instance a name and a look. Keeping the Flare defaults is a great place to start.',
    icon: Paintbrush,
    optional: true,
  },
  email: {
    label: 'Email',
    detail: 'Account recovery, ready',
    title: 'Make your account recoverable.',
    description:
      'Connect your mail provider for password recovery and email verification. You can do this later.',
    icon: Mail,
    optional: true,
  },
  ready: {
    label: 'Ready',
    detail: 'Welcome to your Flare',
    title: 'Your Flare is ready.',
    description:
      'A home for your files, screenshots, and everything you want to share.',
    icon: CheckCheck,
  },
}

const steps = SETUP_STEPS.map((id) => ({ id, ...stepDetails[id] }))

type FormError = { message: string; field?: string }

// Phones show the steps in one row. A long label ("Appearance") gets a wider
// column, so the current step's outline fits around it without crowding its
// neighbours.
const stepColumns = steps
  .map((item) => (item.label.length > 8 ? 'minmax(0,1.3fr)' : 'minmax(0,1fr)'))
  .join(' ')

// The ready step's next-step links, on the same surface as the cards.
const nextStepClassName =
  'group rounded-2xl border border-border/60 bg-panel p-6 shadow-sm transition-colors hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background'

const initialData: SetupData = {
  admin: { name: '', email: '', password: '' },
  storage: {
    provider: 'local',
    s3: {
      bucket: '',
      region: '',
      accessKeyId: '',
      secretAccessKey: '',
      endpoint: '',
      forcePathStyle: false,
    },
  },
  registrations: { enabled: true, disabledMessage: '' },
}

type StepCheck =
  | { ok: true; patch: Partial<SetupData> }
  | { ok: false; message: string; field: string }

/** Validates the account or storage step before moving on. */
function checkStep(step: 'account' | 'storage', data: SetupData): StepCheck {
  if (step === 'account') {
    const result = setupAdminSchema.safeParse(data.admin)
    if (result.success) return { ok: true, patch: { admin: result.data } }
    const issue = result.error.issues[0]
    return {
      ok: false,
      message: issue.message,
      field: `admin.${issue.path.join('.')}`,
    }
  }
  const result = storageSettingsSchema.safeParse(data.storage)
  if (result.success) return { ok: true, patch: { storage: result.data } }
  const issue = result.error.issues[0]
  return {
    ok: false,
    message: issue.message,
    field: `storage.${issue.path.join('.')}`,
  }
}

type CreateOutcome = 'signed-in' | 'created'

/**
 * Creates the instance and signs in to it. Rejects only when the account
 * wasn't created; `onCreated` runs as soon as it exists.
 */
async function createInstance(
  data: SetupData,
  onCreated: () => void
): Promise<CreateOutcome> {
  const response = await fetch('/api/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })
  if (!response.ok)
    throw await refusal(
      response,
      'We couldn’t create your instance. Please try again.'
    )
  onCreated()
  try {
    const session = await signIn('credentials', {
      email: data.admin.email,
      password: data.admin.password,
      redirect: false,
    })
    return session?.ok && !session.error ? 'signed-in' : 'created'
  } catch {
    return 'created'
  }
}

export function SetupWizard({
  documentationUrl,
  resumeStep,
  initialEmailEnabled = false,
  initialEmailRecoveryEnabled = false,
}: {
  documentationUrl: string
  /** Set once the instance exists: the step to continue from. */
  resumeStep?: SetupResumeStep
  initialEmailEnabled?: boolean
  initialEmailRecoveryEnabled?: boolean
}) {
  const router = useRouter()
  const markSetupComplete = useMarkSetupComplete()
  const [step, setStep] = useState<SetupStep>(resumeStep ?? 'account')
  const [data, setData] = useState<SetupData>(initialData)
  const [created, setCreated] = useState(resumeStep !== undefined)
  const [busy, setBusy] = useState(false)
  const [needsSignIn, setNeedsSignIn] = useState(false)
  const [error, setError] = useState<FormError | null>(null)
  const [emailEnabled, setEmailEnabled] = useState(initialEmailEnabled)
  const [emailRecoveryEnabled, setEmailRecoveryEnabled] = useState(
    initialEmailRecoveryEnabled
  )
  const heading = useRef<HTMLHeadingElement>(null)
  const submitting = useRef(false)
  const index = steps.findIndex((item) => item.id === step)

  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
    window.scrollTo({ top: 0 })
  }, [step])

  function go(next: SetupStep) {
    setError(null)
    setStep(next)
    if (isSetupResumeStep(next)) {
      // Keep only the resumable stage in the URL; credentials stay in memory.
      window.history.replaceState(null, '', getSetupResumePath(next))
    }
  }

  function showValidation(message: string, field?: string) {
    setError({ message, field })
    if (field) document.getElementById(`setup-${field}`)?.focus()
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (submitting.current || created) return
    setError(null)
    if (step === 'account' || step === 'storage') {
      const checked = checkStep(step, data)
      if (!checked.ok) {
        showValidation(checked.message, checked.field)
        return
      }
      setData((previous) => ({ ...previous, ...checked.patch }))
      go(step === 'account' ? 'storage' : 'access')
      return
    }
    const result = setupSchema.safeParse(data)
    if (!result.success) {
      showValidation(result.error.issues[0].message)
      return
    }
    submitting.current = true
    setBusy(true)
    void createInstance(result.data, () => {
      setCreated(true)
      markSetupComplete()
      setData((previous) => ({
        ...previous,
        admin: { ...previous.admin, password: '' },
        storage: {
          ...previous.storage,
          s3: { ...previous.storage.s3, accessKeyId: '', secretAccessKey: '' },
        },
      }))
    })
      .then(
        (outcome) => {
          // An account that exists but couldn't sign in continues after
          // signing in again.
          if (outcome === 'created') setNeedsSignIn(true)
          go('appearance')
        },
        (cause: unknown) => {
          showValidation(
            cause instanceof Error
              ? cause.message
              : 'Setup couldn’t be saved. Please try again.'
          )
        }
      )
      .finally(() => {
        setBusy(false)
        submitting.current = false
      })
  }

  const updateAdmin = (key: keyof SetupData['admin'], value: string) =>
    setData((previous) => ({
      ...previous,
      admin: { ...previous.admin, [key]: value },
    }))
  const updateS3 = (
    key: keyof SetupData['storage']['s3'],
    value: string | boolean
  ) =>
    setData((previous) => ({
      ...previous,
      storage: {
        ...previous.storage,
        s3: { ...previous.storage.s3, [key]: value },
      },
    }))

  return (
    <div className="relative isolate min-h-screen">
      <DynamicBackground />
      <div className="mx-auto w-full max-w-6xl px-4 pb-10 pt-6 sm:px-8 sm:pt-10">
        <SetupHeader documentationUrl={documentationUrl} />

        <div className="grid gap-8 lg:grid-cols-[230px_minmax(0,1fr)] lg:gap-12">
          <StepRail index={index} created={created} busy={busy} onGo={go} />

          <main className="min-w-0 space-y-6 pb-8">
            <StepIntro
              headingRef={heading}
              index={index}
              needsSignIn={needsSignIn}
            />

            {needsSignIn ? (
              <SignInCard step={step} />
            ) : step === 'appearance' ? (
              <SetupAppearance
                onComplete={() => {
                  go('email')
                  router.refresh()
                }}
                onSkip={() => go('email')}
              />
            ) : step === 'email' ? (
              <EmailStep
                onSkip={() => go('ready')}
                onComplete={(config) => {
                  setEmailEnabled(config.enabled)
                  setEmailRecoveryEnabled(
                    config.enabled && config.recovery.enabled
                  )
                  go('ready')
                }}
              />
            ) : step === 'ready' ? (
              <ReadyStep
                emailEnabled={emailEnabled}
                emailRecoveryEnabled={emailRecoveryEnabled}
              />
            ) : (
              <form onSubmit={submit} noValidate className="space-y-5">
                {step === 'account' && (
                  <AccountStep
                    admin={data.admin}
                    busy={busy}
                    errorField={error?.field}
                    onChange={updateAdmin}
                  />
                )}

                {step === 'storage' && (
                  <StorageStep
                    storage={data.storage}
                    busy={busy}
                    errorField={error?.field}
                    onProviderChange={(provider) =>
                      setData((previous) => ({
                        ...previous,
                        storage: { ...previous.storage, provider },
                      }))
                    }
                    onS3Change={updateS3}
                  />
                )}

                {step === 'access' && (
                  <AccessStep
                    data={data}
                    busy={busy}
                    errorField={error?.field}
                    onRegistrationsChange={(registrations) =>
                      setData((previous) => ({
                        ...previous,
                        registrations: {
                          ...previous.registrations,
                          ...registrations,
                        },
                      }))
                    }
                  />
                )}

                {error && (
                  <Alert variant="destructive">
                    <AlertCircle aria-hidden="true" />
                    <AlertDescription>{error.message}</AlertDescription>
                  </Alert>
                )}
                <WizardActions
                  index={index}
                  step={step}
                  busy={busy}
                  onBack={() => go(steps[index - 1].id)}
                />
              </form>
            )}
          </main>
        </div>
        <footer className="mt-6 border-t pt-6 text-center text-xs text-muted-foreground">
          Flare · Open source. Self-hosted. Yours.
        </footer>
      </div>
    </div>
  )
}

function SetupHeader({ documentationUrl }: { documentationUrl: string }) {
  return (
    <header className="mb-8 flex flex-wrap items-center justify-between gap-4 border-b pb-6 sm:mb-12">
      <div className="flex items-center gap-3">
        <span className="flex h-11 w-11 items-center justify-center rounded-xl border bg-card">
          <Icons.logo className="h-7 w-7" />
        </span>
        <span className="flare-text text-2xl tracking-tight">Flare</span>
      </div>
      <div className="flex items-center gap-4">
        {/* A greeting, not a control: plain text beside the guide. */}
        <span className="hidden text-sm text-muted-foreground sm:inline">
          Welcome home
        </span>
        <Button variant="outline" asChild>
          <a href={documentationUrl} target="_blank" rel="noopener noreferrer">
            <BookOpen aria-hidden="true" />
            Setup guide
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </Button>
      </div>
    </header>
  )
}

function StepRail({
  index,
  created,
  busy,
  onGo,
}: {
  index: number
  created: boolean
  busy: boolean
  onGo: (step: SetupStep) => void
}) {
  return (
    <aside>
      <div className="lg:sticky lg:top-8">
        <nav aria-label="Setup progress">
          <ol
            className="grid grid-cols-[var(--setup-steps)] gap-1 lg:grid-cols-1 lg:gap-2"
            style={{ '--setup-steps': stepColumns } as CSSProperties}
          >
            {steps.map((item, position) => {
              const done = position < index
              const active = position === index
              const canReturn = !created && position < index && !busy
              return (
                <li
                  key={item.id}
                  aria-current={active ? 'step' : undefined}
                  className="flex justify-center lg:block"
                >
                  {/* On phones a tile is at least its column's width
                      and grows evenly past it if its label is longer,
                      so the label stays inside the current step's
                      outline. */}
                  <button
                    type="button"
                    disabled={!canReturn}
                    onClick={() => onGo(item.id)}
                    className={cn(
                      'flex w-max min-w-full shrink-0 flex-col items-center gap-2 rounded-xl px-1.5 py-3 text-center disabled:cursor-default lg:w-full lg:flex-row lg:gap-3 lg:px-3 lg:text-left',
                      active && 'border bg-panel shadow-sm',
                      !active && 'border border-transparent',
                      canReturn && 'hover:bg-muted/30'
                    )}
                    aria-label={`${item.label}${done ? ', completed' : active ? ', current step' : ''}`}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        'flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-xs font-medium',
                        active
                          ? 'border-primary bg-primary text-primary-foreground'
                          : done
                            ? 'border-primary/30 text-foreground'
                            : 'text-muted-foreground'
                      )}
                    >
                      {done ? <Check className="h-3.5 w-3.5" /> : position + 1}
                    </span>
                    <span className="min-w-0">
                      <span
                        className={cn(
                          'block text-[10px] font-medium sm:text-xs lg:text-sm',
                          !active && !done && 'text-muted-foreground'
                        )}
                      >
                        {item.label}
                      </span>
                      <span className="mt-0.5 hidden text-xs text-muted-foreground lg:block">
                        {item.detail}
                      </span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ol>
        </nav>
        <div className="mt-10 hidden border-t px-3 pt-6 lg:block">
          <ShieldCheck className="mb-3 h-5 w-5 text-muted-foreground" />
          <p className="text-sm font-medium">Your files. Your home.</p>
          <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
            Hosted by you, shaped around you. You can revisit these choices in
            Settings whenever you like.
          </p>
        </div>
      </div>
    </aside>
  )
}

function SignInCard({ step }: { step: SetupStep }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Continue with your new account</CardTitle>
        <CardDescription>
          Use the email address and password you just chose. Your account and
          storage settings are already saved.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button asChild>
          <Link href={getSetupSignInPath(step)}>
            Sign in to continue
            <ArrowRight aria-hidden="true" />
          </Link>
        </Button>
      </CardContent>
    </Card>
  )
}

function ReadyStep({
  emailEnabled,
  emailRecoveryEnabled,
}: {
  emailEnabled: boolean
  emailRecoveryEnabled: boolean
}) {
  return (
    <div className="space-y-5">
      <Card className="overflow-hidden">
        <CardHeader className="space-y-4 pb-5">
          <span className="flex h-12 w-12 items-center justify-center rounded-xl border bg-primary/5">
            <CheckCheck className="h-6 w-6" />
          </span>
          <CardTitle className="text-xl">
            All set. Make yourself at home.
          </CardTitle>
          <CardDescription>
            Your administrator account, storage, and registration settings are
            saved. The rest can grow with you.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {emailEnabled && (
            <Alert variant="info" role="status">
              <MailCheck aria-hidden="true" />
              <AlertDescription>
                Email is configured.{' '}
                <Link
                  href="/auth/verify-email"
                  className="font-medium underline underline-offset-4"
                >
                  Verify your email address
                </Link>{' '}
                {emailRecoveryEnabled
                  ? 'to make password recovery available for your account.'
                  : 'to confirm the address associated with your account.'}
              </AlertDescription>
            </Alert>
          )}
          <Button asChild className="h-11 w-full sm:w-auto">
            <Link href="/dashboard">
              Open my workspace
              <ArrowRight aria-hidden="true" />
            </Link>
          </Button>
        </CardContent>
      </Card>
      <div className="grid gap-3 sm:grid-cols-2">
        <Link href="/dashboard/upload" className={nextStepClassName}>
          <Folder className="mb-4 h-5 w-5 text-muted-foreground" />
          <p className="font-medium">
            Share your first file
            <span
              aria-hidden="true"
              className="ml-2 inline-block transition-transform group-hover:translate-x-1"
            >
              →
            </span>
          </p>
          <p className="mt-2 text-pretty text-sm text-muted-foreground">
            Drop in a screenshot and make your first link.
          </p>
        </Link>
        <Link
          href="/dashboard/settings?section=appearance"
          className={nextStepClassName}
        >
          <Sparkles className="mb-4 h-5 w-5 text-muted-foreground" />
          <p className="font-medium">
            Keep making it yours
            <span
              aria-hidden="true"
              className="ml-2 inline-block transition-transform group-hover:translate-x-1"
            >
              →
            </span>
          </p>
          <p className="mt-2 text-pretty text-sm text-muted-foreground">
            Explore themes, branding, and your share pages.
          </p>
        </Link>
      </div>
    </div>
  )
}

type FieldOptions = {
  type?: string
  hint?: string
  placeholder?: string
  autoComplete?: string
  optional?: boolean
}

function SetupField({
  path,
  label,
  value,
  onChange,
  disabled,
  invalid,
  options,
}: {
  path: string
  label: string
  value: string
  onChange: (value: string) => void
  disabled: boolean
  invalid: boolean
  options: FieldOptions
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={`setup-${path}`}>
        {label}
        {options.optional && (
          <>
            {' '}
            <span className="font-normal text-muted-foreground">
              (optional)
            </span>
          </>
        )}
      </Label>
      <Input
        id={`setup-${path}`}
        type={options.type || 'text'}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={options.placeholder}
        autoComplete={options.autoComplete}
        disabled={disabled}
        aria-invalid={invalid}
        aria-describedby={options.hint ? `setup-${path}-hint` : undefined}
      />
      {options.hint && (
        <p
          id={`setup-${path}-hint`}
          className="text-pretty text-xs text-muted-foreground"
        >
          {options.hint}
        </p>
      )}
    </div>
  )
}

/** Renders a step's text fields with its busy and error state. */
function fieldRenderer(busy: boolean, errorField: string | undefined) {
  return function field(
    path: string,
    label: string,
    value: string,
    onChange: (value: string) => void,
    options: FieldOptions = {}
  ) {
    return (
      <SetupField
        path={path}
        label={label}
        value={value}
        onChange={onChange}
        disabled={busy}
        invalid={errorField === path}
        options={options}
      />
    )
  }
}

function AccountStep({
  admin,
  busy,
  errorField,
  onChange,
}: {
  admin: SetupData['admin']
  busy: boolean
  errorField?: string
  onChange: (key: keyof SetupData['admin'], value: string) => void
}) {
  const field = fieldRenderer(busy, errorField)
  return (
    <Card>
      <CardHeader>
        <CardTitle>Create your admin account</CardTitle>
        <CardDescription>
          This account will manage your instance and its settings.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {field(
          'admin.name',
          'Username',
          admin.name,
          (value) => onChange('name', value),
          {
            placeholder: 'Your name or handle',
            autoComplete: 'username',
          }
        )}
        {field(
          'admin.email',
          'Email address',
          admin.email,
          (value) => onChange('email', value),
          {
            type: 'email',
            placeholder: 'you@example.com',
            autoComplete: 'email',
            hint: 'Use an address you own. You can enable recovery in the email step.',
          }
        )}
        {field(
          'admin.password',
          'Password',
          admin.password,
          (value) => onChange('password', value),
          {
            type: 'password',
            placeholder: 'Choose a strong password',
            autoComplete: 'new-password',
            hint: `At least ${ACCOUNT_PASSWORD_MIN_LENGTH} characters.`,
          }
        )}
      </CardContent>
    </Card>
  )
}

function StorageStep({
  storage,
  busy,
  errorField,
  onProviderChange,
  onS3Change,
}: {
  storage: SetupData['storage']
  busy: boolean
  errorField?: string
  onProviderChange: (provider: 'local' | 's3') => void
  onS3Change: (
    key: keyof SetupData['storage']['s3'],
    value: string | boolean
  ) => void
}) {
  const field = fieldRenderer(busy, errorField)
  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle id="setup-storage-title">Choose your storage</CardTitle>
          <CardDescription>
            Flare will use this location for new uploads.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <RadioGroup
            value={storage.provider}
            onValueChange={(value) => onProviderChange(value as 'local' | 's3')}
            disabled={busy}
            aria-labelledby="setup-storage-title"
            className="gap-3 sm:grid-cols-2"
          >
            <SetupOption
              id="setup-storage-local"
              value="local"
              selected={storage.provider === 'local'}
              visual={
                <SetupOptionIcon>
                  <HardDrive aria-hidden="true" />
                </SetupOptionIcon>
              }
              title="Local storage"
              description="Simple and ready to go. Store uploads on your Flare server."
            />
            <SetupOption
              id="setup-storage-s3"
              value="s3"
              selected={storage.provider === 's3'}
              visual={
                <SetupOptionIcon>
                  <Cloud aria-hidden="true" />
                </SetupOptionIcon>
              }
              title="S3-compatible storage"
              description="Use a bucket from Amazon S3, MinIO, or another compatible provider."
            />
          </RadioGroup>
          {storage.provider === 'local' && (
            <Alert variant="info" role="status">
              <InfoIcon aria-hidden="true" />
              <AlertDescription>
                Keep your uploads directory on a persistent volume and include
                it in your backups.
              </AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>
      {storage.provider === 's3' && (
        <Card>
          <CardHeader>
            <CardTitle>Your bucket details</CardTitle>
            <CardDescription>
              Use the connection details from your storage provider.
              Connectivity is not tested during setup.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="grid gap-5 sm:grid-cols-2">
              {field(
                'storage.s3.bucket',
                'Bucket name',
                storage.s3.bucket,
                (value) => onS3Change('bucket', value),
                { placeholder: 'flare-uploads' }
              )}
              {field(
                'storage.s3.region',
                'Region',
                storage.s3.region,
                (value) => onS3Change('region', value),
                { placeholder: 'us-east-1' }
              )}
              {field(
                'storage.s3.accessKeyId',
                'Access key ID',
                storage.s3.accessKeyId,
                (value) => onS3Change('accessKeyId', value),
                { autoComplete: 'off' }
              )}
              {field(
                'storage.s3.secretAccessKey',
                'Secret access key',
                storage.s3.secretAccessKey,
                (value) => onS3Change('secretAccessKey', value),
                { type: 'password', autoComplete: 'off' }
              )}
            </div>
            {field(
              'storage.s3.endpoint',
              'Custom endpoint',
              storage.s3.endpoint || '',
              (value) => onS3Change('endpoint', value),
              {
                type: 'url',
                placeholder: 'https://storage.example.com',
                hint: 'Leave blank for Amazon S3. Use the endpoint your provider supplies for other services.',
                optional: true,
              }
            )}
            {/* The switch row used across Settings. */}
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0 flex-1 space-y-0.5">
                <Label htmlFor="setup-path-style">Use path-style URLs</Label>
                <p className="text-pretty text-sm text-muted-foreground">
                  Enable if your S3-compatible provider requires it.
                </p>
              </div>
              <Switch
                id="setup-path-style"
                checked={storage.s3.forcePathStyle}
                onCheckedChange={(value) => onS3Change('forcePathStyle', value)}
              />
            </div>
          </CardContent>
        </Card>
      )}
    </>
  )
}

function AccessStep({
  data,
  busy,
  errorField,
  onRegistrationsChange,
}: {
  data: SetupData
  busy: boolean
  errorField?: string
  onRegistrationsChange: (
    registrations: Partial<SetupData['registrations']>
  ) => void
}) {
  const field = fieldRenderer(busy, errorField)
  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle id="setup-access-title">
            Who can create an account?
          </CardTitle>
          <CardDescription>
            Your administrator account is included either way.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <RadioGroup
            value={data.registrations.enabled ? 'open' : 'private'}
            onValueChange={(value) =>
              onRegistrationsChange({ enabled: value === 'open' })
            }
            disabled={busy}
            aria-labelledby="setup-access-title"
            className="gap-3 sm:grid-cols-2"
          >
            <SetupOption
              id="setup-access-open"
              value="open"
              selected={data.registrations.enabled}
              visual={
                <SetupOptionIcon>
                  <Users aria-hidden="true" />
                </SetupOptionIcon>
              }
              title="Open registration"
              description="Let people create their own accounts on your instance."
            />
            <SetupOption
              id="setup-access-private"
              value="private"
              selected={!data.registrations.enabled}
              visual={
                <SetupOptionIcon>
                  <ShieldCheck aria-hidden="true" />
                </SetupOptionIcon>
              }
              title="Private instance"
              description="Keep sign-ups closed. You can create accounts for others later."
            />
          </RadioGroup>
          {!data.registrations.enabled &&
            field(
              'registrations.disabledMessage',
              'Message for visitors',
              data.registrations.disabledMessage || '',
              (value) => onRegistrationsChange({ disabledMessage: value }),
              {
                placeholder: 'Ask me for an invite.',
                optional: true,
              }
            )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Ready to create your instance</CardTitle>
          <CardDescription>
            Next, you can personalize your instance and add email. Both are
            optional.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-4 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-muted-foreground">Administrator</dt>
              <dd className="mt-1 break-words font-medium">
                {data.admin.email}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Storage</dt>
              <dd className="mt-1 font-medium">
                {data.storage.provider === 'local'
                  ? 'Local storage'
                  : 'S3-compatible storage'}
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>
    </>
  )
}

function WizardActions({
  index,
  step,
  busy,
  onBack,
}: {
  index: number
  step: SetupStep
  busy: boolean
  onBack: () => void
}) {
  return (
    <SetupActions>
      {index > 0 ? (
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={onBack}
          className={setupSecondaryActionClassName}
        >
          <ArrowLeft aria-hidden="true" />
          Back
        </Button>
      ) : (
        <span className="hidden text-xs text-muted-foreground sm:block">
          A few choices. Then you’re home.
        </span>
      )}
      <Button
        type="submit"
        disabled={busy}
        className={setupPrimaryActionClassName}
      >
        {busy ? (
          <>
            <Icons.spinner className="animate-spin" aria-hidden="true" />
            Creating your instance…
          </>
        ) : (
          <>
            {step === 'access' ? 'Create my instance' : 'Continue'}
            <ArrowRight aria-hidden="true" />
          </>
        )}
      </Button>
    </SetupActions>
  )
}

function StepIntro({
  headingRef,
  index,
  needsSignIn,
}: {
  headingRef: RefObject<HTMLHeadingElement | null>
  index: number
  needsSignIn: boolean
}) {
  const current = steps[index]
  return (
    <div className="space-y-3">
      <p className="text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">
        Step {index + 1} of {steps.length}
        {current.optional && ' · Optional'}
      </p>
      <h1
        ref={headingRef}
        tabIndex={-1}
        className="text-3xl font-semibold tracking-tight outline-none sm:text-4xl"
      >
        {needsSignIn ? 'Your account is ready.' : current.title}
      </h1>
      <p className="max-w-2xl text-pretty text-sm leading-relaxed text-muted-foreground sm:text-base">
        {needsSignIn
          ? 'Your instance was created successfully. Sign in to finish the optional steps.'
          : current.description}
      </p>
    </div>
  )
}

function EmailStep({
  onSkip,
  onComplete,
}: {
  onSkip: () => void
  onComplete: (config: EmailConfig) => void
}) {
  return (
    <div className="space-y-5">
      {/* The form is long, so say where the way to skip it is:
          the footer every step shares. */}
      <Alert variant="info" role="status">
        <InfoIcon aria-hidden="true" />
        <AlertTitle>Prefer to do this later?</AlertTitle>
        <AlertDescription>
          Choose <strong>Set up email later</strong> at the end of this step.
          You can add a mail provider any time in{' '}
          <strong>Settings → Email</strong>.
        </AlertDescription>
      </Alert>
      <EmailSettings setup onSkip={onSkip} onComplete={onComplete} />
    </div>
  )
}
