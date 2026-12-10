'use client'

import { type RefObject, useRef, useState } from 'react'

import { useInfiniteQuery } from '@tanstack/react-query'
import { Laptop, RefreshCw } from 'lucide-react'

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
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

import {
  BROWSER_SESSION_DAYS,
  LOGIN_HISTORY_DAYS,
} from '@/lib/auth/security/policy'
import { apiRequest } from '@/lib/client/request'

import {
  ACCOUNT_DATA,
  type SessionScope,
  SessionScoped,
  accountKey,
  useAccountQuery,
} from '@/hooks/use-account-query'
import { useRequestLifetime } from '@/hooks/use-request-lifetime'
import { useSignOut } from '@/hooks/use-sign-out'
import { useToast } from '@/hooks/use-toast'

type BrowserSession = {
  id: string
  createdAt: string
  lastSeenAt: string
  expiresAt: string
  authMethod: string
  ipAddress: string | null
  userAgent: string | null
  current: boolean
}
type LoginAttempt = {
  id: string
  createdAt: string
  authMethod: string
  outcome: string
  ipAddress: string | null
  userAgent: string | null
}
type HistoryPage = { attempts: LoginAttempt[]; nextCursor: string | null }

const activityFailed = 'Unable to load account activity. Please try again.'
/** Sign-in attempts the history shows before it is asked for more. */
const RECENT_ATTEMPTS = 5
/** How many more each press shows: one page of the history. */
const ATTEMPTS_PER_LOAD = 25

function methodName(method: string) {
  return (
    (
      {
        credentials: 'Password',
        recovery: 'Authenticator recovery',
        passkey: 'Passkey',
        'passkey-recovery': 'Passkey recovery',
        oidc: 'Single sign-on',
      } as Record<string, string>
    )[method] || 'Sign-in'
  )
}
function deviceName(agent: string | null) {
  if (!agent) return 'Unknown browser'
  const browser = /Edg\//.test(agent)
    ? 'Edge'
    : /Firefox\//.test(agent)
      ? 'Firefox'
      : /Chrome\//.test(agent)
        ? 'Chrome'
        : /Safari\//.test(agent)
          ? 'Safari'
          : 'Browser'
  const platform = /iPhone|iPad/.test(agent)
    ? 'iOS'
    : /Android/.test(agent)
      ? 'Android'
      : /Windows/.test(agent)
        ? 'Windows'
        : /Macintosh|Mac OS X/.test(agent)
          ? 'macOS'
          : /Linux/.test(agent)
            ? 'Linux'
            : ''
  return platform ? `${browser} on ${platform}` : browser
}
function date(value: string) {
  // react-doctor-disable-next-line react-doctor/no-locale-format-in-render -- sessions and history are fetched in the browser, so this never renders on the server
  return new Date(value).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

export function ProfileSessions() {
  return (
    <SessionScoped>
      {(scope) => <AccountSessions scope={scope} />}
    </SessionScoped>
  )
}

type Sessions = ReturnType<
  typeof useAccountQuery<{ sessions: BrowserSession[] }>
>

/** Which sessions an action ends: one of the others, or all of the others. */
type SignOutTarget = BrowserSession | 'others'

function AccountSessions({ scope }: { scope: SessionScope }) {
  const { toast } = useToast()
  const lifetime = useRequestLifetime()
  const card = useRef<HTMLDivElement>(null)
  const [signingOut, setSigningOut] = useState(false)
  const [outcome, setOutcome] = useState('all')
  const sessions = useAccountQuery<{ sessions: BrowserSession[] }>(
    'profile-sessions',
    '/api/profile/sessions',
    { fallback: activityFailed, refetchOnWindowFocus: true }
  )
  const signOutFailed = (error: unknown) => {
    if (lifetime.current.signal.aborted) return
    toast({
      title: 'Couldn’t sign out',
      description: error instanceof Error ? error.message : 'Please try again.',
      variant: 'destructive',
    })
    void sessions.refetch()
  }
  const signOutHere = useSignOut({ onError: signOutFailed })
  async function end(target: SignOutTarget, signal: AbortSignal) {
    const result = await apiRequest<{
      signedOut: boolean
      revokedCount: number
    }>(
      target === 'others'
        ? '/api/profile/sessions?except=current'
        : `/api/profile/sessions/${encodeURIComponent(target.id)}`,
      { method: 'DELETE', signal, fallback: 'Please try again.' }
    )
    // Only this browser's own session answers so, and its row has no button.
    if (result.signedOut) return signOutHere()
    await sessions.refetch()
    if (signal.aborted) return
    // The button that was pressed is gone with its session.
    card.current?.focus({ preventScroll: true })
    toast({
      title:
        target === 'others'
          ? result.revokedCount === 1
            ? 'Signed out 1 other session'
            : `Signed out ${result.revokedCount} other sessions`
          : `Signed out ${deviceName(target.userAgent)}`,
    })
  }
  async function signOut(target: SignOutTarget) {
    const { signal } = lifetime.current
    if (signingOut || signal.aborted) return
    setSigningOut(true)
    try {
      await end(target, signal)
    } catch (error) {
      signOutFailed(error)
    }
    if (!signal.aborted) setSigningOut(false)
  }
  return (
    <>
      <SessionsCard
        card={card}
        sessions={sessions}
        signingOut={signingOut}
        onSignOut={(target) => void signOut(target)}
      />
      <LoginHistoryCard
        scope={scope}
        outcome={outcome}
        onOutcomeChange={setOutcome}
      />
    </>
  )
}

function SessionsCard({
  card,
  sessions,
  signingOut,
  onSignOut,
}: {
  card: RefObject<HTMLDivElement | null>
  sessions: Sessions
  signingOut: boolean
  onSignOut: (target: SignOutTarget) => void
}) {
  const others = sessions.data?.sessions.some((session) => !session.current)
  return (
    <Card
      ref={card}
      id="active-sessions"
      tabIndex={-1}
      className="scroll-mt-28 outline-none"
    >
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1.5">
            <CardTitle>Active sessions</CardTitle>
          </div>
          <Button
            variant="outline"
            className="shrink-0"
            onClick={() => void sessions.refetch()}
            disabled={sessions.isFetching}
            aria-label="Refresh active sessions"
          >
            <RefreshCw />
            Refresh
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {sessions.isPending && (
          <p
            role="status"
            className="animate-reveal text-sm text-muted-foreground"
          >
            Loading active sessions…
          </p>
        )}
        {sessions.isError && (
          <p role="alert" className="text-sm text-destructive">
            {sessions.error.message}
          </p>
        )}
        {sessions.data?.sessions.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No active sessions. Sign in again to continue.
          </p>
        )}
        {sessions.data?.sessions.map((session) => (
          <div
            key={session.id}
            className="flex flex-col gap-4 rounded-xl border bg-muted/30 p-4 sm:flex-row sm:items-start sm:justify-between"
          >
            <div className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <Laptop
                  className="h-4 w-4 text-muted-foreground"
                  aria-hidden="true"
                />
                {/* Row titles and metadata use one size on every tab. */}
                <span className="text-sm font-medium">
                  {deviceName(session.userAgent)}
                </span>
                {session.current && <Badge>This browser</Badge>}
              </div>
              <MetaLine
                className="text-xs text-muted-foreground"
                items={[
                  { key: 'method', text: methodName(session.authMethod) },
                  {
                    key: 'address',
                    text: session.ipAddress || 'IP unavailable',
                  },
                ]}
              />
              <dl className="space-y-1 text-xs text-muted-foreground">
                <div>
                  <dt className="inline">Signed in: </dt>
                  <dd className="inline">{date(session.createdAt)}</dd>
                </div>
                <div>
                  <dt className="inline">Last active: </dt>
                  <dd className="inline">{date(session.lastSeenAt)}</dd>
                </div>
                <div>
                  <dt className="inline">Expires: </dt>
                  <dd className="inline">{date(session.expiresAt)}</dd>
                </div>
              </dl>
              {session.userAgent && (
                <details className="text-xs text-muted-foreground">
                  <summary className="cursor-pointer">Browser details</summary>
                  <p className="mt-2 break-words">{session.userAgent}</p>
                </details>
              )}
            </div>
            {/* This browser signs out with the page's own Sign out button. */}
            {!session.current && (
              <Button
                variant="outline"
                size="sm"
                className="shrink-0 self-start"
                onClick={() => onSignOut(session)}
                disabled={signingOut}
              >
                Sign out
              </Button>
            )}
          </div>
        ))}
        <div className="flex flex-col gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="max-w-lg text-xs text-muted-foreground">
            Sessions expire {BROWSER_SESSION_DAYS} days after sign-in. Signing
            one out doesn’t affect API tokens. Browser and IP details may be
            inaccurate.
          </p>
          {others && (
            <Button
              variant="outline"
              className="w-full shrink-0 sm:w-auto"
              onClick={() => onSignOut('others')}
              disabled={signingOut}
            >
              Sign out everywhere else
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  )
}

function LoginHistoryCard({
  scope,
  outcome,
  onOutcomeChange,
}: {
  scope: SessionScope
  outcome: string
  onOutcomeChange: (outcome: string) => void
}) {
  const history = useInfiniteQuery({
    queryKey: accountKey('profile-login-history', scope, outcome),
    ...ACCOUNT_DATA,
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) =>
      apiRequest<HistoryPage>(
        `/api/profile/login-history?outcome=${outcome}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`,
        { signal, fallback: activityFailed }
      ),
    getNextPageParam: (last) => last.nextCursor || undefined,
  })
  const attempts = history.data?.pages.flatMap((page) => page.attempts) || []
  // The newest few answer "was that me?"; the rest are one press away.
  const [shown, setShown] = useState(RECENT_ATTEMPTS)
  const more = attempts.length > shown || history.hasNextPage
  const showMore = () => {
    // Everything read so far is on screen, so read the next page.
    if (attempts.length <= shown && history.hasNextPage)
      void history.fetchNextPage()
    setShown(shown + ATTEMPTS_PER_LOAD)
  }
  return (
    <Card id="login-history" className="scroll-mt-28 outline-none">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1.5">
            <CardTitle>Login history</CardTitle>
            <CardDescription>
              Sign-in attempts from the last {LOGIN_HISTORY_DAYS} days.
            </CardDescription>
          </div>
          <div className="w-full space-y-1 sm:w-44">
            <Label htmlFor="login-outcome" className="sr-only">
              Login outcome
            </Label>
            <Select
              value={outcome}
              onValueChange={(value) => {
                setShown(RECENT_ATTEMPTS)
                onOutcomeChange(value)
              }}
            >
              <SelectTrigger id="login-outcome">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All attempts</SelectItem>
                <SelectItem value="success">Successful</SelectItem>
                <SelectItem value="failure">Failed</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {history.isPending && (
          <p
            role="status"
            className="animate-reveal text-sm text-muted-foreground"
          >
            Loading login history…
          </p>
        )}
        {history.isError && (
          <div role="alert" className="space-y-2 text-sm text-destructive">
            <p>{history.error.message}</p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void history.refetch()}
            >
              Try again
            </Button>
          </div>
        )}
        {!history.isPending && !history.isError && !attempts.length && (
          <p className="text-sm text-muted-foreground">
            No sign-in attempts match this filter.
          </p>
        )}
        {attempts.slice(0, shown).map((attempt) => (
          <div
            key={attempt.id}
            className="space-y-1 rounded-xl border bg-muted/30 px-4 py-3"
          >
            {/* The outcome follows the title on its line, like the other
              status badges. */}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <p className="min-w-0 text-sm font-medium">
                {methodName(attempt.authMethod)} ·{' '}
                {deviceName(attempt.userAgent)}
              </p>
              <Badge
                variant={attempt.outcome === 'success' ? 'success' : 'danger'}
              >
                {attempt.outcome === 'success' ? 'Successful' : 'Failed'}
              </Badge>
            </div>
            <MetaLine
              className="text-xs text-muted-foreground"
              items={[
                { key: 'date', text: date(attempt.createdAt) },
                {
                  key: 'address',
                  text: attempt.ipAddress || 'IP unavailable',
                },
              ]}
            />
          </div>
        ))}
        {more && (
          <Button
            variant="outline"
            onClick={showMore}
            disabled={history.isFetchingNextPage}
          >
            {history.isFetchingNextPage ? 'Loading…' : 'Load more attempts'}
          </Button>
        )}
        <p className="text-xs text-muted-foreground">
          A failed attempt means someone tried to sign in to your account; it
          does not prove they had your password.
        </p>
      </CardContent>
    </Card>
  )
}
