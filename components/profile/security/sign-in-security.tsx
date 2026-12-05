'use client'

import { useEffect, useState } from 'react'

import type { PublicKeyCredentialCreationOptionsJSON } from '@simplewebauthn/browser'
import { Check, KeyRound, Loader2, Pencil, Plus, Trash2 } from 'lucide-react'
import { useSession } from 'next-auth/react'

import { usePasskeysSupported } from '@/components/auth/passkey-sign-in'
import {
  type AccountPasskey,
  type SecurityStatus,
  hasRecentSecurityProof,
  passkeyError,
} from '@/components/auth/security-api'
import { MetaLine } from '@/components/shared/meta-line'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

import {
  MAX_PASSKEYS,
  SECURITY_CHALLENGE_MINUTES,
  TOTP_CODE_PATTERN,
  TOTP_DIGITS,
  TOTP_PLACEHOLDER,
} from '@/lib/auth/security/policy'
import { apiRequest } from '@/lib/client/request'

import { useRequestLifetime } from '@/hooks/use-request-lifetime'
import { useSecurityStatus } from '@/hooks/use-security-status'
import { useSignOut } from '@/hooks/use-sign-out'

import { checkManagementProof } from './management-proof'
import { readSecurityProof } from './read-security-proof'
import { RecoveryCodes } from './recovery-codes'
import { SecurityProof } from './security-proof'

type Action =
  | 'setup'
  | 'disable'
  | 'codes'
  | 'add-passkey'
  | 'rename-passkey'
  | 'remove-passkey'
  | 'require-passkey'
  | 'allow-other-methods'
  | 'passkey-codes'
type Setup = { secret: string; uri: string; challengeId: string; qr?: string }
type Proof = ReturnType<typeof readSecurityProof>

const titles: Record<Action, string> = {
  setup: 'Set up your authenticator',
  disable: 'Turn off two-factor authentication?',
  codes: 'Replace your recovery codes?',
  'add-passkey': 'Add a passkey',
  'rename-passkey': 'Rename passkey',
  'remove-passkey': 'Remove this passkey?',
  'require-passkey': 'Require passkey to sign in',
  'allow-other-methods': 'Allow other sign-in methods',
  'passkey-codes': 'Replace passkey recovery codes',
}

/** The submit button's label once the authenticator setup has started. */
const submitLabels: Record<Action, string> = {
  setup: 'Continue',
  codes: 'Replace recovery codes',
  disable: 'Turn off two-factor authentication',
  'add-passkey': 'Create passkey',
  'rename-passkey': 'Save name',
  'require-passkey': 'Require passkey',
  'allow-other-methods': 'Allow other methods',
  'passkey-codes': 'Replace codes',
  'remove-passkey': 'Remove passkey',
}

/** What a dialog's description says before anything is done. */
function actionDescription(
  action: Action | null,
  setup: Setup | null,
  status: SecurityStatus | undefined,
  selectedPasskey: AccountPasskey | null
) {
  switch (action) {
    case 'require-passkey':
      return 'Confirm a registered passkey, then save ten emergency passkey recovery codes. Password, authenticator, and SSO sign-in will stop. Your existing credentials stay saved, and all browser sessions will end.'
    case 'allow-other-methods':
      return 'Your saved password or SSO method will be allowed again, with any existing authenticator requirement. Dedicated passkey recovery codes will stop working. Registered passkeys stay saved, and all browser sessions will end.'
    case 'passkey-codes':
      return 'All previous passkey recovery codes will stop working immediately. Save the new set before signing in again. Each code grants full access with only your email address.'
    case 'setup':
      return setup
        ? 'Scan the QR code with your authenticator app, then enter the code it generates.'
        : 'First, confirm your identity. You will connect your app in the next step.'
    case 'codes':
      return 'Your old recovery codes will stop working immediately. Save the new set before signing in again.'
    case 'disable':
      return status?.passkeyRequired
        ? 'Your saved authenticator and its recovery codes will be removed. Your passkey requirement stays on, so password sign-in will remain blocked.'
        : 'Your password will no longer need an authenticator code. Existing recovery codes will also stop working.'
    case 'add-passkey':
      return 'Give your passkey a name you will recognize, then follow your browser’s instructions.'
    case 'remove-passkey':
      return `“${selectedPasskey?.name}” will no longer sign in to Flare. This does not delete it from your device or password manager.`
    default:
      return 'Choose a name that helps you recognize this device or password manager.'
  }
}

function dialogTitle(
  action: Action | null,
  codes: string[] | null,
  passkeyCodes: boolean,
  complete: boolean
) {
  if (codes)
    return passkeyCodes
      ? 'Save your passkey recovery codes'
      : 'Save your recovery codes'
  if (complete) return 'Your security settings are updated'
  return action ? titles[action] : 'Sign-in security'
}

function dialogDescription(
  action: Action | null,
  codes: string[] | null,
  complete: boolean,
  setup: Setup | null,
  status: SecurityStatus | undefined,
  selectedPasskey: AccountPasskey | null
) {
  if (codes)
    return 'These codes are shown only once. Save them before continuing.'
  if (complete)
    return 'For your protection, all previous sessions have ended. Sign in again to continue.'
  return actionDescription(action, setup, status, selectedPasskey)
}

/** What a finished action leaves the dialog showing. */
type Outcome =
  | { setup: Setup }
  | { codes: string[] }
  | { complete: true }
  | { renamed: true }

/** Starts authenticator setup: the secret, and its QR code drawn here. */
async function startTotpSetup(
  proof: Proof,
  signal: AbortSignal
): Promise<Outcome | null> {
  const [next, QRCode] = await Promise.all([
    apiRequest<Setup>('/api/auth/security/totp/setup', {
      body: proof,
      signal,
    }),
    // Generate the QR locally: the provisioning secret never goes to a third-party image service.
    import('qrcode').catch(() => undefined),
  ])
  if (signal.aborted) return null
  const qr = QRCode
    ? await QRCode.toDataURL(next.uri, { width: 224, margin: 2 }).catch(
        () => undefined
      )
    : undefined
  if (signal.aborted) return null
  return { setup: { ...next, qr } }
}

async function addPasskey(
  proof: Proof,
  name: FormDataEntryValue | null,
  signal: AbortSignal
): Promise<Outcome> {
  const [{ startRegistration }, result] = await Promise.all([
    import('@simplewebauthn/browser'),
    apiRequest<{
      options: PublicKeyCredentialCreationOptionsJSON
      challengeId: string
    }>('/api/auth/security/passkeys/options', {
      body: { ...proof, name },
      signal,
    }),
  ])
  const response = await startRegistration({ optionsJSON: result.options })
  await apiRequest('/api/auth/security/passkeys/verify', {
    body: { challengeId: result.challengeId, response },
    signal,
  })
  return { complete: true }
}

/**
 * Sends `action` to the server. Returns what the dialog shows next, or null
 * when the page has gone away meanwhile.
 */
async function performAction(
  action: Action,
  {
    setup,
    proof,
    data,
    selectedPasskey,
    signal,
  }: {
    setup: Setup | null
    proof: Proof
    data: FormData
    selectedPasskey: AccountPasskey | null
    signal: AbortSignal
  }
): Promise<Outcome | null> {
  switch (action) {
    case 'setup': {
      if (!setup) return startTotpSetup(proof, signal)
      const result = await apiRequest<{ recoveryCodes: string[] }>(
        '/api/auth/security/totp/enable',
        {
          body: {
            code: data.get('setup-code'),
            challengeId: setup.challengeId,
          },
          signal,
        }
      )
      return { codes: result.recoveryCodes }
    }
    case 'codes': {
      const result = await apiRequest<{ recoveryCodes: string[] }>(
        '/api/auth/security/recovery-codes',
        { body: proof, signal }
      )
      return { codes: result.recoveryCodes }
    }
    case 'disable':
      await apiRequest('/api/auth/security/totp/disable', {
        body: proof,
        signal,
      })
      return { complete: true }
    case 'require-passkey':
    case 'passkey-codes': {
      const result = await apiRequest<{ recoveryCodes: string[] }>(
        action === 'require-passkey'
          ? '/api/auth/security/passkeys/require'
          : '/api/auth/security/passkeys/recovery-codes',
        {
          body: action === 'require-passkey' ? { required: true } : {},
          signal,
        }
      )
      return { codes: result.recoveryCodes }
    }
    case 'allow-other-methods':
      await apiRequest('/api/auth/security/passkeys/require', {
        body: { required: false },
        signal,
      })
      return { complete: true }
    case 'add-passkey':
      return addPasskey(proof, data.get('passkey-name'), signal)
    default: {
      if (!selectedPasskey) return null
      const rename = action === 'rename-passkey'
      await apiRequest(
        `/api/auth/security/passkeys/${encodeURIComponent(selectedPasskey.id)}`,
        {
          method: rename ? 'PATCH' : 'DELETE',
          body: {
            ...proof,
            ...(rename ? { name: data.get('passkey-name') } : {}),
          },
          signal,
        }
      )
      return rename ? { renamed: true } : { complete: true }
    }
  }
}

export function SignInSecurity() {
  const { data: session, status } = useSession()
  const userId = session?.user?.id
  if (status !== 'authenticated' || !userId) return null
  // Inline passkey confirmation refreshes this account's session; keep its
  // dialog open while the account-and-session-scoped status query refreshes.
  return <AccountSignInSecurity key={userId} />
}

function AccountSignInSecurity() {
  const { data: session } = useSession()
  const {
    data: status,
    isPending,
    error: loadError,
    refetch,
  } = useSecurityStatus()
  const supported = usePasskeysSupported()
  const [action, setAction] = useState<Action | null>(null)
  const [selectedPasskey, setSelectedPasskey] = useState<AccountPasskey | null>(
    null
  )
  const [setup, setSetup] = useState<Setup | null>(null)
  const [codes, setCodes] = useState<string[] | null>(null)
  const passkeyCodes =
    action === 'require-passkey' || action === 'passkey-codes'
  const [complete, setComplete] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const lifetime = useRequestLifetime()
  const signOut = useSignOut({
    onError: () => {
      if (lifetime.current.signal.aborted) return
      setError('Unable to open sign-in. Open the login page to sign in again.')
      setBusy(false)
    },
  })

  useEffect(() => {
    if (!codes) return
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warnBeforeLeaving)
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving)
  }, [codes])

  async function openAction(next: Action, passkey?: AccountPasskey) {
    const { signal } = lifetime.current
    if (signal.aborted) return
    setAction(next)
    setSelectedPasskey(passkey ?? null)
    setSetup(null)
    setCodes(null)
    setComplete(false)
    setError(null)
    setNotice(null)
    // Fresh-authentication eligibility expires even while this page stays open.
    setBusy(true)
    await refetch()
      .then((result) => {
        if (!signal.aborted && result.error)
          setError(
            'Unable to refresh your security settings. Try again or sign in again.'
          )
      })
      .finally(() => {
        if (!signal.aborted) setBusy(false)
      })
  }

  function closeDialog() {
    if (busy || codes || complete) return
    setAction(null)
    setSetup(null)
    setError(null)
  }

  async function signInAgain() {
    if (lifetime.current.signal.aborted) return
    setBusy(true)
    await signOut()
  }

  /** Checks the proof is still fresh, then performs `action`. */
  async function apply(
    action: Action,
    proof: Proof,
    data: FormData,
    signal: AbortSignal
  ) {
    // Proof can expire while a dialog remains open. Restore its controls before sending a mutation.
    if (!setup) {
      const requirement = await checkManagementProof(
        refetch,
        proof,
        action === 'require-passkey'
      )
      if (signal.aborted) return
      if (requirement) {
        setError(requirement)
        return
      }
    }
    const outcome = await performAction(action, {
      setup,
      proof,
      data,
      selectedPasskey,
      signal,
    })
    if (!outcome) return
    if ('setup' in outcome) {
      setSetup(outcome.setup)
    } else if ('codes' in outcome) {
      setSetup(null)
      setCodes(outcome.codes)
    } else if ('renamed' in outcome) {
      setAction(null)
      setNotice('Passkey renamed.')
      await refetch()
    } else {
      setComplete(true)
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const { signal } = lifetime.current
    if (!action || busy || signal.aborted) return
    const form = event.currentTarget
    const proof = readSecurityProof(form)
    const data = new FormData(form)
    setBusy(true)
    setError(null)
    try {
      await apply(action, proof, data, signal)
    } catch (cause) {
      if (!signal.aborted) {
        setError(passkeyError(cause))
        // A recent passkey/SSO proof may have expired while this dialog was open.
        void refetch()
      }
    }
    if (!signal.aborted) setBusy(false)
  }

  const blocked = !setup && !!status && proofOutstanding(status, action)

  return (
    <Card id="sign-in-security" className="scroll-mt-28 outline-none">
      <CardHeader>
        <CardTitle>Sign-in security</CardTitle>
        <CardDescription>
          Add another layer of protection, or sign in with a passkey.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {isPending && (
          <p role="status" className="text-sm text-muted-foreground">
            Loading your security settings…
          </p>
        )}
        {loadError && (
          <div role="alert" className="space-y-3">
            <p className="text-sm text-destructive">
              Unable to load your security settings. Sign in again if your
              session has expired.
            </p>
            <Button type="button" variant="outline" onClick={() => refetch()}>
              Try again
            </Button>
          </div>
        )}
        {notice && (
          <p role="status" className="text-sm text-primary">
            {notice}
          </p>
        )}
        {status && (
          <>
            <AuthenticatorSection status={status} onAction={openAction} />
            <PasskeysSection
              status={status}
              supported={supported}
              hasEmail={!!session?.user.email}
              onAction={openAction}
            />
          </>
        )}
      </CardContent>
      <Dialog
        open={action !== null}
        onOpenChange={(open) => {
          if (!open) closeDialog()
        }}
      >
        <DialogContent
          showCloseButton={!codes && !complete && !busy}
          onEscapeKeyDown={(event) => {
            if (busy || codes || complete) event.preventDefault()
          }}
          onPointerDownOutside={(event) => {
            if (busy || codes || complete) event.preventDefault()
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {dialogTitle(action, codes, passkeyCodes, complete)}
            </DialogTitle>
            <DialogDescription>
              {dialogDescription(
                action,
                codes,
                complete,
                setup,
                status,
                selectedPasskey
              )}
            </DialogDescription>
          </DialogHeader>
          {error && (
            <p
              role="alert"
              className="rounded-xl border border-danger/30 bg-danger/10 p-3 text-sm"
            >
              {error}
            </p>
          )}
          {codes ? (
            <RecoveryCodes
              codes={codes}
              kind={passkeyCodes ? 'passkey' : 'authenticator'}
              onDone={() => {
                setCodes(null)
                setComplete(true)
              }}
            />
          ) : (
            <DialogForm
              complete={complete}
              action={action}
              status={status}
              setup={setup}
              selectedPasskey={selectedPasskey}
              busy={busy}
              blocked={blocked}
              onSignInAgain={signInAgain}
              onSubmit={submit}
              onCancel={closeDialog}
              onBusyChange={setBusy}
              onConfirmed={async () => {
                const { signal } = lifetime.current
                if (signal.aborted) return
                const result = await refetch()
                if (signal.aborted) return
                if (result.error) throw result.error
                setError(null)
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </Card>
  )
}

/** Whether the dialog still waits for a fresh SSO sign-in or passkey. */
function proofOutstanding(status: SecurityStatus, action: Action | null) {
  const needsSso =
    !status.passkeyRequired &&
    !status.hasPassword &&
    !hasRecentSecurityProof(status) &&
    !status.canUseRecentSso
  const needsPasskey =
    action === 'require-passkey'
      ? !status.canUseRecentPasskey
      : status.passkeyRequired && !hasRecentSecurityProof(status)
  return needsSso || needsPasskey
}

function AuthenticatorSection({
  status,
  onAction,
}: {
  status: SecurityStatus
  onAction: (action: Action) => void
}) {
  return (
    <section aria-labelledby="authenticator-heading" className="space-y-4">
      <div>
        {/* Status badges follow the title on its line, at every
            width. Sub-section headings sit below the card title. */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h3 id="authenticator-heading" className="text-sm font-medium">
            Authenticator app
          </h3>
          <Badge variant={status.twoFactorEnabled ? 'success' : 'outline'}>
            {status.twoFactorEnabled && <Check aria-hidden="true" />}
            {status.twoFactorEnabled ? 'Enabled' : 'Not enabled'}
          </Badge>
        </div>
        <p className="mt-1 max-w-xl text-sm text-muted-foreground">
          Use a six-digit code after your password when you sign in.
        </p>
      </div>
      {status.twoFactorEnabled ? (
        <AuthenticatorEnabled status={status} onAction={onAction} />
      ) : status.hasPassword ? (
        <Button
          type="button"
          variant="outline"
          className="w-full sm:w-auto"
          onClick={() => onAction('setup')}
        >
          Set up authenticator
        </Button>
      ) : (
        <p className="rounded-xl border bg-muted/30 p-4 text-sm text-muted-foreground">
          Your account signs in through SSO. Manage two-factor authentication
          with your identity provider. You can also add a passkey below.
        </p>
      )}
    </section>
  )
}

function AuthenticatorEnabled({
  status,
  onAction,
}: {
  status: SecurityStatus
  onAction: (action: Action) => void
}) {
  return (
    <div className="space-y-3 rounded-xl border bg-muted/30 p-4">
      {status.passkeyRequired && (
        <p className="text-sm text-muted-foreground">
          Your authenticator is saved, but password and authenticator sign-in
          are blocked while a passkey is required.
        </p>
      )}
      <div className="flex items-center gap-2 text-sm font-medium">
        <KeyRound className="h-4 w-4" aria-hidden="true" />
        {status.recoveryCodesRemaining} recovery{' '}
        {status.recoveryCodesRemaining === 1 ? 'code' : 'codes'} remaining
      </div>
      <p className="text-sm text-muted-foreground">
        Keep recovery codes somewhere safe in case you lose access to your
        authenticator.
      </p>
      {status.recoveryCodesRemaining <= 2 && (
        <p className="text-sm text-destructive">
          {status.recoveryCodesRemaining === 0
            ? 'You have no recovery codes left. Replace them now to keep a way back in.'
            : 'Replace your recovery codes soon so you always have a way back in.'}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onAction('codes')}
        >
          Replace recovery codes
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => onAction('disable')}
        >
          Turn off
        </Button>
      </div>
    </div>
  )
}

function PasskeysSection({
  status,
  supported,
  hasEmail,
  onAction,
}: {
  status: SecurityStatus
  supported: boolean
  hasEmail: boolean
  onAction: (action: Action, passkey?: AccountPasskey) => void
}) {
  const atLimit = status.passkeys.length >= MAX_PASSKEYS
  const available = supported && status.passkeysAvailable
  const lastRequired = status.passkeyRequired && status.passkeys.length === 1
  return (
    <section
      aria-labelledby="passkeys-heading"
      className="space-y-4 border-t pt-6"
    >
      <div>
        <h3 id="passkeys-heading" className="text-sm font-medium">
          Passkeys
        </h3>
        <p className="mt-1 max-w-xl text-sm text-muted-foreground">
          Sign in with your fingerprint, face, device PIN, or security key. A
          passkey replaces both your password and authenticator code.
        </p>
      </div>
      {status.passkeys.length > 0 ? (
        <ul className="divide-y rounded-xl border bg-muted/30">
          {status.passkeys.map((passkey) => (
            <PasskeyItem
              key={passkey.id}
              passkey={passkey}
              removable={!lastRequired}
              onAction={onAction}
            />
          ))}
        </ul>
      ) : (
        <div className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
          No passkeys yet. Add one from a device or password manager you trust.
        </div>
      )}
      <Button
        type="button"
        variant="outline"
        className="w-full sm:w-auto"
        disabled={!available || atLimit}
        onClick={() => onAction('add-passkey')}
      >
        <Plus aria-hidden="true" />
        Add a passkey
      </Button>
      {!available && (
        <p className="text-xs text-muted-foreground">
          Passkeys require a supported browser at your instance’s configured
          HTTPS address, or localhost for development.
        </p>
      )}
      {atLimit && (
        <p className="text-xs text-muted-foreground">
          You can keep up to {MAX_PASSKEYS} passkeys. Remove one before adding
          another.
        </p>
      )}
      {lastRequired && (
        <p className="text-xs text-muted-foreground">
          Add a second passkey before removing your last one, or explicitly
          allow other sign-in methods.
        </p>
      )}
      {(status.passkeys.length > 0 || status.passkeyRequired) && (
        <RequirePasskeyPanel
          status={status}
          canRequire={hasEmail && available}
          hasEmail={hasEmail}
          onAction={onAction}
        />
      )}
    </section>
  )
}

function PasskeyItem({
  passkey,
  removable,
  onAction,
}: {
  passkey: AccountPasskey
  removable: boolean
  onAction: (action: Action, passkey?: AccountPasskey) => void
}) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 p-4">
      <div className="min-w-0 flex-1">
        <p className="break-words text-sm font-medium">{passkey.name}</p>
        <MetaLine
          className="mt-1 text-xs text-muted-foreground"
          items={[
            {
              key: 'added',
              // react-doctor-disable-next-line react-doctor/no-locale-format-in-render -- security settings are fetched in the browser, so this never renders on the server
              text: `Added ${new Date(passkey.createdAt).toLocaleDateString()}`,
            },
            {
              key: 'used',
              text: passkey.lastUsedAt
                ? // react-doctor-disable-next-line react-doctor/no-locale-format-in-render -- security settings are fetched in the browser, so this never renders on the server
                  `Last used ${new Date(passkey.lastUsedAt).toLocaleDateString()}`
                : 'Not used yet',
            },
          ]}
        />
      </div>
      <div className="flex gap-1">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`Rename ${passkey.name}`}
          onClick={() => onAction('rename-passkey', passkey)}
        >
          <Pencil className="h-4 w-4" aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`Remove ${passkey.name}`}
          disabled={!removable}
          onClick={() => onAction('remove-passkey', passkey)}
        >
          <Trash2 className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
    </li>
  )
}

function RequirePasskeyPanel({
  status,
  canRequire,
  hasEmail,
  onAction,
}: {
  status: SecurityStatus
  canRequire: boolean
  hasEmail: boolean
  onAction: (action: Action) => void
}) {
  return (
    <div className="space-y-4 rounded-xl border bg-muted/30 p-4">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h4 className="text-sm font-medium">Require passkey to sign in</h4>
        <Badge variant="outline">
          {status.passkeyRequired ? 'Required' : 'Optional'}
        </Badge>
      </div>
      <p className="text-sm text-muted-foreground">
        {status.passkeyRequired
          ? 'Only a passkey or a dedicated passkey recovery code can sign in. Password, authenticator, and SSO sign-in are blocked until you explicitly allow them again.'
          : 'Require a passkey and block password, authenticator, and SSO sign-in. You will save a separate set of emergency passkey recovery codes.'}
      </p>
      {status.passkeyRequired ? (
        <>
          <p className="text-sm font-medium">
            {status.passkeyRecoveryCodesRemaining} passkey recovery{' '}
            {status.passkeyRecoveryCodesRemaining === 1 ? 'code' : 'codes'}{' '}
            remaining
          </p>
          {status.passkeyRecoveryCodesRemaining <= 2 && (
            <p className="text-sm text-destructive">
              Replace your passkey recovery codes now to keep an emergency way
              back in.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-auto min-h-9 whitespace-normal py-1.5"
              onClick={() => onAction('passkey-codes')}
            >
              Replace passkey recovery codes
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-auto min-h-9 whitespace-normal py-1.5"
              onClick={() => onAction('allow-other-methods')}
            >
              Allow other sign-in methods
            </Button>
          </div>
        </>
      ) : (
        <>
          {!hasEmail && (
            <p className="text-sm text-muted-foreground">
              Add an email address to your account first. Your email identifies
              the account when using emergency recovery codes.
            </p>
          )}
          <Button
            type="button"
            variant="outline"
            className="h-auto min-h-9 w-full whitespace-normal py-1.5 sm:w-auto"
            disabled={!canRequire}
            onClick={() => onAction('require-passkey')}
          >
            Require passkey to sign in
          </Button>
        </>
      )}
    </div>
  )
}

/** Sign in again once a change is done, or the action's form. */
function DialogForm({
  complete,
  action,
  status,
  onSignInAgain,
  ...form
}: {
  complete: boolean
  action: Action | null
  status?: SecurityStatus
  setup: Setup | null
  selectedPasskey: AccountPasskey | null
  busy: boolean
  blocked: boolean
  onSignInAgain: () => void
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void
  onCancel: () => void
  onBusyChange: (busy: boolean) => void
  onConfirmed: () => Promise<void>
}) {
  if (complete)
    return (
      <Button
        type="button"
        className="w-full"
        disabled={form.busy}
        onClick={onSignInAgain}
      >
        {form.busy ? 'Opening sign-in…' : 'Sign in again'}
      </Button>
    )
  if (!status || !action) return null
  return <ActionForm action={action} status={status} {...form} />
}

function ActionForm({
  action,
  status,
  setup,
  selectedPasskey,
  busy,
  blocked,
  onSubmit,
  onCancel,
  onBusyChange,
  onConfirmed,
}: {
  action: Action
  status: SecurityStatus
  setup: Setup | null
  selectedPasskey: AccountPasskey | null
  busy: boolean
  /** The proof the dialog asks for has not been given yet. */
  blocked: boolean
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void
  onCancel: () => void
  onBusyChange: (busy: boolean) => void
  onConfirmed: () => Promise<void>
}) {
  return (
    <form onSubmit={onSubmit} className="space-y-5" aria-busy={busy}>
      {setup ? (
        <TotpSetupFields setup={setup} busy={busy} />
      ) : (
        <>
          {(action === 'add-passkey' || action === 'rename-passkey') && (
            <div className="space-y-2">
              <Label htmlFor="passkey-name">Passkey name</Label>
              <Input
                id="passkey-name"
                name="passkey-name"
                defaultValue={selectedPasskey?.name ?? ''}
                placeholder="For example, Personal laptop"
                maxLength={64}
                required
                disabled={busy}
                autoFocus
              />
            </div>
          )}
          <SecurityProof
            status={status}
            busy={busy}
            requirePasskey={action === 'require-passkey'}
            showHint={action !== 'setup'}
            onBusyChange={onBusyChange}
            onConfirmed={onConfirmed}
          />
        </>
      )}
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          variant={
            action === 'disable' || action === 'remove-passkey'
              ? 'destructive'
              : 'default'
          }
          disabled={busy || blocked}
        >
          {busy ? (
            <>
              <Loader2 className="animate-spin" aria-hidden="true" />
              Please wait…
            </>
          ) : action === 'setup' && setup ? (
            'Enable two-factor authentication'
          ) : (
            submitLabels[action]
          )}
        </Button>
      </DialogFooter>
    </form>
  )
}

function TotpSetupFields({ setup, busy }: { setup: Setup; busy: boolean }) {
  return (
    <>
      <div className="space-y-4 rounded-xl border bg-muted/30 p-4">
        {setup.qr && (
          <div className="mx-auto w-fit rounded-xl bg-white p-2">
            <img
              src={setup.qr}
              width={224}
              height={224}
              alt="QR code for adding Flare to your authenticator app"
              className="h-auto max-w-full"
              data-sensitive="true"
            />
          </div>
        )}
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">
            Or enter this setup key manually
          </p>
          <code
            className="block break-all rounded-lg border bg-background p-3 text-center text-sm tracking-wide select-all"
            data-sensitive="true"
          >
            {setup.secret}
          </code>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Keep this key private. Setup expires after{' '}
          {SECURITY_CHALLENGE_MINUTES} minutes; cancel and start again if
          needed.
        </p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="setup-code">Authenticator code</Label>
        <Input
          data-sensitive="true"
          id="setup-code"
          name="setup-code"
          placeholder={TOTP_PLACEHOLDER}
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern={TOTP_CODE_PATTERN}
          maxLength={TOTP_DIGITS}
          required
          disabled={busy}
          autoFocus
        />
      </div>
    </>
  )
}
