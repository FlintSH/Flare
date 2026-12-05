'use client'

import {
  FormEvent,
  type ReactNode,
  useState,
  useSyncExternalStore,
} from 'react'

import Link from 'next/link'

import {
  AlertCircle,
  ArrowUpRight,
  Bot,
  Check,
  Copy,
  Info,
  RefreshCw,
  Send,
  SlidersHorizontal,
} from 'lucide-react'

import { PermissionGate } from '@/components/roles/permission-gate'
import { MetaLine } from '@/components/shared/meta-line'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

import { apiRequest } from '@/lib/client/request'
import {
  API_SCOPE_CATALOG,
  MCP_SCOPE,
  holdsAdminScope,
} from '@/lib/integrations/bearer-routes'
import {
  CONNECTION_NAME_MAX_LENGTH,
  WEBHOOK_URL_MAX_LENGTH,
} from '@/lib/integrations/limits'
import { scopeAvailable } from '@/lib/mcp/catalog'
import { allows } from '@/lib/permissions/actions'

import { useAccountQuery } from '@/hooks/use-account-query'
import { usePermissions } from '@/hooks/use-permissions'

import { ActionCardHeader, AddTrigger } from './action-card-header'
import { AgentsCard } from './agents-card'
import type { AgentConnection } from './connected-agents'
import { ScopePicker } from './scope-picker'
import { DEFAULT_TOKEN_LIFETIME, allowedLifetime, tokenExpiry } from './shared'
import { TokenLifetime } from './token-lifetime'

type Token = {
  id: string
  name: string
  scopes: string[]
  profileId: string | null
  expiresAt: string | null
  revokedAt: string | null
  lastUsedAt: string | null
}
type Can = ReturnType<typeof usePermissions>['can']
type Hook = { id: string; name: string; url: string; enabled: boolean }
type Delivery = {
  id: string
  eventId: string
  webhookId: string
  status: string
  attempts: number
  lastError: string | null
  createdAt: string
  availableAt: string
}
type Snapshot = {
  tokens: Token[]
  webhooks: Hook[]
  deliveries: Delivery[]
  profiles: { id: string; name: string }[]
  /**
   * Whether the MCP server is on, where agents connect (null for the
   * address this page was opened at) and whether administration through MCP
   * is on. Sent to accounts that manage tokens.
   */
  mcp?: { enabled: boolean; url: string | null; administration: boolean }
  /** The agents that signed in through the browser. Sent with `mcp`. */
  connections?: AgentConnection[]
}
const deliveryTone = (status: string) =>
  status === 'failed'
    ? 'danger'
    : status === 'delivered'
      ? 'success'
      : 'neutral'
// Text links, underlined like the other links on the profile tabs.
const tipLinkClassName =
  'inline-flex items-center gap-1 rounded-sm font-medium text-primary underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background'

/**
 * A pointer to another tab. Tips sit between the cards, so they take the
 * card surface and its 24px inner edges; the info icon and the text link
 * mark them as guidance rather than content. Both tips on this tab use it.
 */
function Tip({
  title,
  children,
  action,
}: {
  title?: string
  children: ReactNode
  action: ReactNode
}) {
  return (
    <Card className="flex gap-3 p-6 text-sm">
      <Info className="mt-0.5 h-4 w-4 shrink-0 text-info" aria-hidden="true" />
      <div className="flex min-w-0 flex-1 flex-col gap-x-6 gap-y-2 sm:flex-row sm:items-start sm:justify-between">
        {/* The lead line is in the text colour; a description under a
            title is muted, like a card description. */}
        <div className="min-w-0 space-y-1">
          {title && <h2 className="font-medium">{title}</h2>}
          <p
            className={
              title
                ? 'max-w-xl text-pretty text-muted-foreground'
                : 'text-pretty'
            }
          >
            {children}
          </p>
        </div>
        <div className="shrink-0">{action}</div>
      </div>
    </Card>
  )
}

type Run = (command: Record<string, unknown>, message: string) => void

const unchanging = () => () => {}

/** Where agents connect: the configured address, or this page's own. */
const mcpAddress = (mcp: { url: string | null }, origin: string) =>
  mcp.url ?? `${origin}/api/mcp`

/** Where this page was opened, for the MCP address; empty on the server. */
function useOrigin() {
  return useSyncExternalStore(
    unchanging,
    () => window.location.origin,
    () => ''
  )
}

export function IntegrationsPanel({
  embedded = false,
  active = true,
  onSetupTool,
}: {
  embedded?: boolean
  /** False while the panel's section is hidden; it then stops polling. */
  active?: boolean
  onSetupTool?: () => void
}) {
  const { can, user } = usePermissions()
  const origin = useOrigin()
  // Delivery statuses change on their own, so a visible panel polls.
  const snapshot = useAccountQuery<Snapshot>(
    'integrations',
    '/api/integrations',
    {
      enabled: active,
      refetchInterval: 5000,
      retry: false,
      fallback: 'Could not load integrations.',
    }
  )
  const data = snapshot.data
  const refresh = snapshot.refetch
  const mcpOn = data?.mcp?.enabled ?? false
  const administration = mcpOn && (data?.mcp?.administration ?? false)
  const [actionError, setError] = useState('')
  const error = actionError || snapshot.error?.message
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState<'token' | 'webhook' | null>(null)
  const [secret, setSecret] = useState<{ value: string; kind: string } | null>(
    null
  )
  const [copied, setCopied] = useState(false)
  const [selectedScopes, setSelectedScopes] = useState<string[]>([])
  const [lifetime, setLifetime] = useState<string>(DEFAULT_TOKEN_LIFETIME)

  async function run(command: Record<string, unknown>, message: string) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await apiRequest<{
        secret?: string
        secretKind?: string
      }>('/api/integrations', {
        body: command,
        fallback: 'Could not save integration.',
        whole: true,
      })
      if (result.secret) {
        setSecret({ value: result.secret, kind: result.secretKind ?? '' })
        setCopied(false)
        setForm(null)
        setSelectedScopes([])
        setLifetime(DEFAULT_TOKEN_LIFETIME)
      }
      setNotice(message)
      await refresh()
    } catch (error) {
      setError(
        error instanceof Error ? error.message : 'Could not save integration.'
      )
    }
    setBusy(false)
  }
  const runCommand: Run = (command, message) => void run(command, message)
  function createToken(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    runCommand(
      {
        action: 'create-token',
        name: values.get('name'),
        scopes: selectedScopes,
        profileId: values.get('profileId') || null,
        expiresAt: tokenExpiry(
          Number(allowedLifetime(lifetime, holdsAdminScope(selectedScopes)))
        ),
      },
      'Token created.'
    )
  }
  function createHook(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    runCommand(
      {
        action: 'create-webhook',
        name: values.get('name'),
        url: values.get('url'),
      },
      'Webhook connected. Copy the signing secret into your receiver.'
    )
  }
  /** Opens or closes a dialog, starting its form over. */
  function openForm(next: 'token' | 'webhook' | null) {
    setForm(next)
    setError('')
    setSelectedScopes([])
    setLifetime(DEFAULT_TOKEN_LIFETIME)
  }

  return (
    <div
      className={
        embedded
          ? 'min-w-0 space-y-6'
          : 'container mx-auto max-w-6xl space-y-6 pb-10'
      }
    >
      {!embedded && <PanelHeading />}
      {allows(user, 'uploaderTools') && (
        <SetupToolTip onSetupTool={onSetupTool} />
      )}
      {error && !form && <ErrorAlert error={error} />}
      {notice && (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      )}
      {secret && (
        <SecretNotice
          secret={secret}
          copied={copied}
          onCopy={async () => {
            try {
              await navigator.clipboard.writeText(secret.value)
              setCopied(true)
            } catch {
              setError('Select and copy the secret above.')
            }
          }}
          onDismiss={() => setSecret(null)}
        />
      )}
      {/* An agent connected with a token is a token, so the card sits above
          the token list those appear in. */}
      {mcpOn && data?.mcp && (
        <PermissionGate permission="tokens.manage">
          <AgentsCard
            url={mcpAddress(data.mcp, origin)}
            connections={data.connections ?? []}
            administration={administration}
            disabled={busy}
            onConnected={() => void refresh()}
            onDisconnect={(connection) =>
              runCommand(
                { action: 'disconnect-agent', id: connection.id },
                'Agent disconnected.'
              )
            }
            onSaved={() => {
              setNotice('Permissions saved.')
              void refresh()
            }}
          />
        </PermissionGate>
      )}
      <div className="grid gap-6 xl:grid-cols-2">
        <PermissionGate permission="tokens.manage">
          <TokensCard
            data={data}
            can={can}
            mcpOn={mcpOn}
            administration={administration}
            busy={busy}
            error={error}
            open={form === 'token'}
            onOpenForm={(open) => openForm(open ? 'token' : null)}
            selectedScopes={selectedScopes}
            onScopesChange={setSelectedScopes}
            lifetime={lifetime}
            onLifetimeChange={setLifetime}
            onSubmit={createToken}
            onRun={runCommand}
          />
        </PermissionGate>
        <PermissionGate permission="webhooks.manage">
          <WebhooksCard
            data={data}
            busy={busy}
            error={error}
            open={form === 'webhook'}
            onOpenForm={(open) => {
              setForm(open ? 'webhook' : null)
              setError('')
              setSelectedScopes([])
            }}
            onSubmit={createHook}
            onRun={runCommand}
          />
        </PermissionGate>
      </div>
      <PermissionGate permission="webhooks.manage">
        <DeliveryHistory
          data={data}
          busy={busy}
          onRefresh={() => void refresh()}
          onRun={runCommand}
        />
      </PermissionGate>
      {/* A tip, not an empty slot: dashed outlines mean empty or drop
          targets. */}
      <Tip
        action={
          <Link
            href="/dashboard/profile?section=uploads"
            className={tipLinkClassName}
          >
            Explore workflows
            <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        }
      >
        Pair your connection with an upload profile to make every upload feel
        automatic.
      </Tip>
    </div>
  )
}

function TokensCard({
  data,
  can,
  mcpOn,
  administration,
  busy,
  error,
  open,
  onOpenForm,
  selectedScopes,
  onScopesChange,
  lifetime,
  onLifetimeChange,
  onSubmit,
  onRun,
}: {
  data?: Snapshot
  can: Can
  mcpOn: boolean
  administration: boolean
  busy: boolean
  error?: string
  open: boolean
  /** Opens or closes the dialog, starting its form over. */
  onOpenForm: (open: boolean) => void
  selectedScopes: string[]
  onScopesChange: (scopes: string[]) => void
  lifetime: string
  onLifetimeChange: (lifetime: string) => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  onRun: Run
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(open) => {
        if (busy) return
        onOpenForm(open)
      }}
    >
      <Card id="api-tokens" className="min-w-0 scroll-mt-28">
        <ActionCardHeader
          title="API tokens"
          description="Optional keys for custom apps and scripts that need specific permissions, an expiration date, or separate revocation."
        >
          {/* Peer card actions share the outline style. */}
          <AddTrigger disabled={busy}>New token</AddTrigger>
        </ActionCardHeader>
        <CardContent className="space-y-5">
          <DialogContent showCloseButton={!busy}>
            <DialogHeader>
              <DialogTitle>New API token</DialogTitle>
              <DialogDescription>
                Choose the actions your custom app can perform and when its
                token expires.
              </DialogDescription>
            </DialogHeader>
            {error && <ErrorAlert error={error} />}
            <NewTokenForm
              busy={busy}
              profiles={data?.profiles}
              can={can}
              mcpOn={mcpOn}
              administration={administration}
              selectedScopes={selectedScopes}
              onScopesChange={onScopesChange}
              lifetime={lifetime}
              onLifetimeChange={onLifetimeChange}
              onCancel={() => onOpenForm(false)}
              onSubmit={onSubmit}
            />
          </DialogContent>
          {/* Each token is an inset, like each webhook beside it. */}
          <div className="space-y-3">
            {!data && (
              <p role="status" className="text-sm text-muted-foreground">
                Loading tokens…
              </p>
            )}
            {data?.tokens.length === 0 && (
              <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
                No API tokens yet. Built-in tool downloads work without one.
              </p>
            )}
            {data?.tokens.map((token) => (
              <TokenItem
                key={token.id}
                token={token}
                profiles={data.profiles}
                can={can}
                mcpOn={mcpOn}
                administration={administration}
                busy={busy}
                onRun={onRun}
              />
            ))}
          </div>
        </CardContent>
      </Card>
    </Dialog>
  )
}

function WebhooksCard({
  data,
  busy,
  error,
  open,
  onOpenForm,
  onSubmit,
  onRun,
}: {
  data?: Snapshot
  busy: boolean
  error?: string
  open: boolean
  /** Opens or closes the dialog, starting its form over. */
  onOpenForm: (open: boolean) => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  onRun: Run
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(open) => {
        if (busy) return
        onOpenForm(open)
      }}
    >
      <Card id="webhooks" className="min-w-0 scroll-mt-28">
        <ActionCardHeader
          title="Webhooks"
          description="Tell your other tools when a file is ready. Connect automations, notifications, and your own services."
        >
          <AddTrigger disabled={busy}>Add webhook</AddTrigger>
        </ActionCardHeader>
        <CardContent className="space-y-5">
          <DialogContent showCloseButton={!busy}>
            <DialogHeader>
              <DialogTitle>Add webhook</DialogTitle>
              <DialogDescription>
                Connect a receiver to get signed metadata when your files are
                ready.
              </DialogDescription>
            </DialogHeader>
            {error && <ErrorAlert error={error} />}
            <NewWebhookForm
              busy={busy}
              onCancel={() => onOpenForm(false)}
              onSubmit={onSubmit}
            />
          </DialogContent>
          <div className="space-y-3">
            {!data && (
              <p role="status" className="text-sm text-muted-foreground">
                Loading webhooks…
              </p>
            )}
            {data?.webhooks.length === 0 && (
              <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
                Connect a receiver to start automating your uploads.
              </p>
            )}
            {data?.webhooks.map((hook) => (
              <WebhookItem
                key={hook.id}
                hook={hook}
                busy={busy}
                onRun={onRun}
              />
            ))}
          </div>
        </CardContent>
      </Card>
    </Dialog>
  )
}

function SetupToolTip({ onSetupTool }: { onSetupTool?: () => void }) {
  return (
    <Tip
      title="Setting up a screenshot tool?"
      action={
        <Link
          href="/dashboard/profile?section=uploads#upload-tools"
          onNavigate={onSetupTool}
          className={tipLinkClassName}
        >
          Set up a tool
          <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
        </Link>
      }
    >
      ShareX, iTake, Flameshot, Spectacle, and Bash have ready-to-use downloads
      with your upload token included. No API key setup needed.
    </Tip>
  )
}

function PanelHeading() {
  return (
    <div>
      <p className="mb-2 text-xs font-semibold uppercase tracking-widest text-primary">
        Your workflow, connected
      </p>
      <h1 className="text-3xl font-bold tracking-tight">Integrations</h1>
      <p className="mt-2 max-w-2xl text-muted-foreground">
        Connect your favorite tools to Flare. Give each connection the access it
        needs and keep uploads moving your way.
      </p>
    </div>
  )
}

function ErrorAlert({ error }: { error: string }) {
  return (
    <Alert variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  )
}

/** A new token or signing secret, shown this once. */
function SecretNotice({
  secret,
  copied,
  onCopy,
  onDismiss,
}: {
  secret: { value: string; kind: string }
  copied: boolean
  onCopy: () => void
  onDismiss: () => void
}) {
  return (
    <div className="space-y-3 rounded-2xl border border-primary/40 bg-primary/10 p-6">
      <h2 className="font-semibold">
        Save your{' '}
        {secret.kind === 'token' ? 'API token' : 'webhook signing secret'}
      </h2>
      <p className="text-sm text-muted-foreground">
        This is the only time it will be shown. Copy it into your tool before
        closing this message.
      </p>
      <div className="flex flex-wrap gap-2">
        <code className="min-w-0 flex-1 break-all rounded-lg bg-background p-3 text-sm">
          {secret.value}
        </code>
        <Button variant="outline" onClick={onCopy}>
          {copied ? <Check /> : <Copy />}
          {copied ? 'Copied' : 'Copy secret'}
        </Button>
      </div>
      <Button variant="ghost" onClick={onDismiss}>
        I saved it
      </Button>
    </div>
  )
}

function NewTokenForm({
  busy,
  profiles,
  can,
  mcpOn,
  administration,
  selectedScopes,
  onScopesChange,
  lifetime,
  onLifetimeChange,
  onCancel,
  onSubmit,
}: {
  busy: boolean
  profiles?: Snapshot['profiles']
  can: Can
  mcpOn: boolean
  administration: boolean
  selectedScopes: string[]
  onScopesChange: (scopes: string[]) => void
  lifetime: string
  onLifetimeChange: (lifetime: string) => void
  onCancel: () => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
}) {
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="token-name">Connection name</Label>
        <Input
          id="token-name"
          name="name"
          placeholder="My automation script"
          required
          maxLength={CONNECTION_NAME_MAX_LENGTH}
        />
      </div>
      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm font-medium">Allowed actions</legend>
        <ScopePicker
          selected={selectedScopes}
          onChange={onScopesChange}
          can={can}
          mcp={mcpOn}
          administration={administration}
          credential="token"
        />
      </fieldset>
      <div className="space-y-2">
        <Label htmlFor="token-profile">Upload profile</Label>
        <NativeSelect
          id="token-profile"
          name="profileId"
          disabled={!selectedScopes.includes('files:upload')}
        >
          <option value="">No profile binding</option>
          {profiles?.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name}
            </option>
          ))}
        </NativeSelect>
        <p className="text-xs text-muted-foreground">
          Bind an uploader to a profile to keep its upload defaults consistent.
        </p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="token-expiry">Expires after</Label>
        <TokenLifetime
          id="token-expiry"
          value={lifetime}
          onChange={onLifetimeChange}
          scopes={selectedScopes}
        />
      </div>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button type="submit" disabled={busy || !selectedScopes.length}>
          Create token
        </Button>
      </div>
    </form>
  )
}

/** How a token was last used, or why it can no longer be. */
function tokenUse(token: Token) {
  if (token.revokedAt) return 'Revoked'
  if (token.expiresAt && new Date(token.expiresAt) <= new Date())
    return 'Expired'
  return token.lastUsedAt
    ? `Used ${new Date(token.lastUsedAt).toLocaleDateString()}`
    : 'Not used yet'
}

function TokenItem({
  token,
  profiles,
  can,
  mcpOn,
  administration,
  busy,
  onRun,
}: {
  token: Token
  profiles: Snapshot['profiles']
  can: Can
  mcpOn: boolean
  administration: boolean
  busy: boolean
  onRun: Run
}) {
  // Agent access says what kind of token it is, so it is not listed among
  // the permissions.
  const agent =
    token.scopes.includes(MCP_SCOPE) &&
    scopeAvailable(MCP_SCOPE, can, mcpOn, administration)
  const tokenScopes = token.scopes.filter(
    (scope) =>
      scope !== MCP_SCOPE && scopeAvailable(scope, can, mcpOn, administration)
  )
  return (
    <div className="rounded-xl border bg-muted/30 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-medium">{token.name}</h3>
          <MetaLine
            className="mt-1 text-xs text-muted-foreground"
            items={[
              { key: 'use', text: tokenUse(token) },
              ...(!token.revokedAt && token.expiresAt
                ? [
                    {
                      key: 'expires',
                      // react-doctor-disable-next-line react-doctor/no-locale-format-in-render -- tokens are fetched in the browser, so this never renders on the server
                      text: `Expires ${new Date(token.expiresAt).toLocaleDateString()}`,
                    },
                  ]
                : []),
            ]}
          />
        </div>
        {!token.revokedAt && (
          <Button
            variant="outline"
            size="sm"
            className="shrink-0 text-destructive hover:bg-danger/10 hover:text-destructive"
            disabled={busy}
            onClick={() =>
              onRun({ action: 'revoke-token', id: token.id }, 'Token revoked.')
            }
          >
            Revoke
          </Button>
        )}
      </div>
      {(agent || tokenScopes.length > 0 || token.profileId) && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {/* What the token is for and the profile it is bound to are a
              different kind of chip from the permissions: outlined, with an
              icon. */}
          {agent && (
            <Badge variant="outline">
              <Bot aria-hidden="true" />
              Agent access
            </Badge>
          )}
          {tokenScopes.map((scope) => (
            <Badge key={scope}>
              {API_SCOPE_CATALOG.find((entry) => entry.scope === scope)
                ?.label || scope}
            </Badge>
          ))}
          {token.profileId && (
            <Badge variant="outline">
              <SlidersHorizontal aria-hidden="true" />
              <span className="sr-only">Upload profile: </span>
              {profiles.find((profile) => profile.id === token.profileId)
                ?.name || 'Bound profile unavailable'}
            </Badge>
          )}
        </div>
      )}
    </div>
  )
}

function NewWebhookForm({
  busy,
  onCancel,
  onSubmit,
}: {
  busy: boolean
  onCancel: () => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
}) {
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="webhook-name">Connection name</Label>
        <Input
          id="webhook-name"
          name="name"
          placeholder="My automation server"
          required
          maxLength={CONNECTION_NAME_MAX_LENGTH}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="webhook-url">Receiver URL</Label>
        <Input
          id="webhook-url"
          name="url"
          type="url"
          placeholder="https://automation.example.com/flare"
          required
          maxLength={WEBHOOK_URL_MAX_LENGTH}
        />
        <p className="text-xs text-muted-foreground">
          Your receiver gets signed file metadata when your uploads finish. File
          contents and passwords are never included.
        </p>
      </div>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          Connect webhook
        </Button>
      </div>
    </form>
  )
}

function WebhookItem({
  hook,
  busy,
  onRun,
}: {
  hook: Hook
  busy: boolean
  onRun: Run
}) {
  return (
    <div className="rounded-xl border bg-muted/30 p-4">
      {/* Status follows the title on its line, like every status badge on
          the profile tabs. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className="min-w-0 break-words text-sm font-medium">{hook.name}</h3>
        <Badge variant={hook.enabled ? 'success' : 'neutral'}>
          {hook.enabled ? 'Enabled' : 'Paused'}
        </Badge>
      </div>
      <p className="mt-1 break-all text-xs text-muted-foreground">{hook.url}</p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !hook.enabled}
          onClick={() =>
            onRun(
              { action: 'test-webhook', id: hook.id },
              'Test queued. Delivery status updates automatically.'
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
            onRun(
              {
                action: 'toggle-webhook',
                id: hook.id,
                enabled: !hook.enabled,
              },
              hook.enabled
                ? 'Webhook paused. Pending deliveries cancelled.'
                : 'Webhook enabled.'
            )
          }
        >
          {hook.enabled ? 'Pause' : 'Enable'}
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="text-destructive hover:bg-danger/10 hover:text-destructive"
          disabled={busy}
          onClick={() =>
            onRun({ action: 'delete-webhook', id: hook.id }, 'Webhook deleted.')
          }
        >
          Delete
        </Button>
      </div>
    </div>
  )
}

function RetryButton({
  delivery,
  busy,
  onRun,
  className,
}: {
  delivery: Delivery
  busy: boolean
  onRun: Run
  className?: string
}) {
  if (delivery.status !== 'failed') return null
  return (
    <Button
      size="sm"
      variant="outline"
      className={className}
      disabled={busy}
      onClick={() =>
        onRun(
          { action: 'retry-delivery', id: delivery.id },
          'Delivery queued for retry.'
        )
      }
    >
      Retry
    </Button>
  )
}

function DeliveryHistory({
  data,
  busy,
  onRefresh,
  onRun,
}: {
  data?: Snapshot
  busy: boolean
  onRefresh: () => void
  onRun: Run
}) {
  return (
    <Card className="min-w-0">
      <ActionCardHeader
        title="Delivery history"
        description="Your latest 50 deliveries. History is kept for 30 days."
      >
        {/* Reloads tokens and webhooks too; the list also updates on its
            own every few seconds. */}
        <Button
          variant="outline"
          className="shrink-0 self-start"
          onClick={onRefresh}
          disabled={busy}
          aria-label="Refresh delivery history"
        >
          <RefreshCw />
          Refresh
        </Button>
      </ActionCardHeader>
      <CardContent>
        {!data && (
          <p role="status" className="text-sm text-muted-foreground">
            Loading deliveries…
          </p>
        )}
        {data?.deliveries.length === 0 && (
          <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
            Send a test or upload a file to see deliveries here.
          </p>
        )}
        {!!data?.deliveries.length && (
          <DeliveryList data={data} busy={busy} onRun={onRun} />
        )}
      </CardContent>
    </Card>
  )
}

function DeliveryList({
  data,
  busy,
  onRun,
}: {
  data: Snapshot
  busy: boolean
  onRun: Run
}) {
  const hookNames = new Map(data.webhooks.map((hook) => [hook.id, hook.name]))
  const hookName = (delivery: Delivery) =>
    hookNames.get(delivery.webhookId) || 'Webhook'
  const eventName = (delivery: Delivery) =>
    delivery.eventId.startsWith('test:') ? 'Test event' : 'File ready'
  return (
    <>
      {/* Phones: one stacked entry per delivery, in the same bordered list
          as the table. */}
      <ul
        className="divide-y rounded-xl border sm:hidden"
        aria-label="Deliveries"
      >
        {data.deliveries.map((delivery) => (
          <li key={delivery.id} className="p-4">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <p className="min-w-0 break-words text-sm font-medium">
                {hookName(delivery)}
              </p>
              <Badge
                variant={deliveryTone(delivery.status)}
                className="capitalize"
              >
                {delivery.status}
              </Badge>
            </div>
            <MetaLine
              className="mt-1 text-xs text-muted-foreground"
              items={[
                { key: 'event', text: eventName(delivery) },
                {
                  key: 'attempts',
                  text: `${delivery.attempts} / 5 attempts`,
                },
              ]}
            />
            {delivery.lastError && (
              <p className="mt-1 text-xs text-muted-foreground">
                {delivery.lastError}
              </p>
            )}
            <p className="mt-1 text-xs text-muted-foreground">
              {/* react-doctor-disable-next-line react-doctor/no-locale-format-in-render -- deliveries are fetched in the browser, so this never renders on the server */}
              {new Date(delivery.createdAt).toLocaleString()}
            </p>
            <RetryButton
              delivery={delivery}
              busy={busy}
              onRun={onRun}
              className="mt-3"
            />
          </li>
        ))}
      </ul>
      {/* Drawn like the short links table: a bordered box with a filled
          header row. */}
      <div className="hidden overflow-hidden rounded-xl border sm:block">
        <Table aria-label="Deliveries">
          <TableHeader className="bg-muted/30">
            <TableRow>
              <TableHead className="pl-4">Connection / event</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Attempts</TableHead>
              {/* Dates end on their header, as in the short links table. */}
              <TableHead className="text-right">Created</TableHead>
              <TableHead className="pr-3">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.deliveries.map((delivery) => (
              <TableRow key={delivery.id}>
                <TableCell className="py-3 pl-4">
                  <p className="font-medium">{hookName(delivery)}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {eventName(delivery)}
                  </p>
                  {delivery.lastError && (
                    <p className="mt-1 max-w-xs text-xs text-muted-foreground">
                      {delivery.lastError}
                    </p>
                  )}
                </TableCell>
                <TableCell>
                  <Badge
                    variant={deliveryTone(delivery.status)}
                    className="capitalize"
                  >
                    {delivery.status}
                  </Badge>
                </TableCell>
                {/* Cells at the table's size, like the short links table:
                    numbers in the text colour, dates muted. */}
                <TableCell className="whitespace-nowrap tabular-nums">
                  {delivery.attempts} / 5
                </TableCell>
                <TableCell className="whitespace-nowrap text-right text-muted-foreground">
                  {/* react-doctor-disable-next-line react-doctor/no-locale-format-in-render -- deliveries are fetched in the browser, so this never renders on the server */}
                  {new Date(delivery.createdAt).toLocaleString()}
                </TableCell>
                <TableCell className="pr-3 text-right">
                  <RetryButton delivery={delivery} busy={busy} onRun={onRun} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </>
  )
}
