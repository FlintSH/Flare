'use client'

import {
  Fragment,
  type ReactNode,
  createElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from 'react'

import {
  type QueryClient,
  type QueryKey,
  type UseQueryOptions,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'

import { useSession } from '@/lib/auth/client'
import type { SessionUser } from '@/lib/auth/server'
import { apiRequest } from '@/lib/client/request'
import { forgetTimelines } from '@/lib/library/timeline-memory'

/** The signed-in account and this browser's session with it. */
export interface SessionScope {
  userId: string
  sessionId: string
  /** Both as one string, which names the session in keys. */
  key: string
}

/** Who is signed in, and what the session lets them see. */
export interface SignedInAccess {
  userId: string
  /** The session's roles, permissions and email standing as one string. */
  access: string
}

function accessOf({
  roles = [],
  permissions = [],
  emailAccessRequired,
}: Partial<
  Pick<SessionUser, 'roles' | 'permissions' | 'emailAccessRequired'>
>) {
  return JSON.stringify([
    roles.map((role) => role.id).sort(),
    [...permissions].sort(),
    emailAccessRequired === true,
  ])
}

function useScope() {
  const { data, status } = useSession()
  // A refresh through `update()` reports `loading` but keeps the session it
  // refreshes, so the scope and its data stay until the session ends.
  const user = status === 'unauthenticated' ? undefined : data?.user
  const userId = user?.id
  const sessionId = user?.sessionId
  const scope = useMemo<SessionScope | null>(
    () =>
      userId && sessionId
        ? { userId, sessionId, key: JSON.stringify([userId, sessionId]) }
        : null,
    [userId, sessionId]
  )
  return { status, scope, access: user ? accessOf(user) : undefined }
}

/** The signed-in session, or null while signed out or before it is known. */
export function useSessionScope() {
  return useScope().scope
}

/**
 * Renders `children` for the signed-in session, from scratch whenever the
 * account or browser session changes, so no state of the previous session
 * survives. Shows `loading` until a session is first known and `signedOut`
 * without one.
 */
export function SessionScoped({
  children,
  loading = null,
  signedOut = null,
}: {
  children: (scope: SessionScope) => ReactNode
  loading?: ReactNode
  signedOut?: ReactNode
}) {
  const { status, scope } = useScope()
  if (!scope) return status === 'loading' ? loading : signedOut
  return createElement(Fragment, { key: scope.key }, children(scope))
}

/**
 * The key of an account's data: its name, the account and browser session,
 * then whatever tells its reads apart.
 */
export function accountKey(
  name: string,
  scope: SessionScope | null,
  ...rest: unknown[]
): QueryKey {
  return [name, scope?.userId, scope?.sessionId, ...rest]
}

/**
 * Account data is read again whenever something starts showing it. The last
 * answer stays for a few minutes after nothing shows it, so a page you come
 * back to draws at once while that read runs. It belongs to one account and
 * browser session, and is forgotten once that session ends here (see
 * `ForgetEndedSessions`).
 */
export const ACCOUNT_DATA = {
  staleTime: 0,
  gcTime: 5 * 60 * 1000,
  meta: { account: true },
} as const

/** Removes every account query that isn't `scope`'s (all of them signed out). */
export function forgetEndedSessions(
  client: QueryClient,
  scope: Pick<SessionScope, 'userId' | 'sessionId'> | null
) {
  forgetTimelines(
    scope ? JSON.stringify([scope.userId, scope.sessionId]) : null
  )
  client.removeQueries({
    predicate: ({ meta, queryKey }) =>
      meta?.account === true &&
      (queryKey[1] !== scope?.userId || queryKey[2] !== scope?.sessionId),
  })
}

/**
 * Forgets the answers read with access the session here no longer has.
 * Another account or signing out removes every one that isn't account data
 * (that goes with its session): it can hold what only the old account could
 * see, such as the indexing details in Settings. New roles for the same
 * account remove what no page shows and read again what one does, so the
 * page and its unsaved edits stay. Signing in keeps what was read signed
 * out, setup's answer included: it was public.
 */
export function forgetOldAccess(
  client: QueryClient,
  before: SignedInAccess | null,
  after: SignedInAccess | null
) {
  if (!before) return
  if (!after || after.userId !== before.userId) {
    client.removeQueries({ predicate: ({ meta }) => meta?.account !== true })
    return
  }
  if (after.access === before.access) return
  client.removeQueries({ type: 'inactive' })
  void client.invalidateQueries()
}

/**
 * Forgets every account query of a session other than the current one, as
 * soon as the account or browser session changes or signs out, and the
 * answers read with access the session no longer has (`forgetOldAccess`).
 */
export function ForgetEndedSessions() {
  const client = useQueryClient()
  const { status, scope, access } = useScope()
  // A refresh through `update()` keeps the session (see `useScope`); only an
  // answer about who is signed in counts.
  const settled = status !== 'loading' || !!scope
  const userId = scope?.userId
  const sessionId = scope?.sessionId
  useEffect(() => {
    if (!settled) return
    forgetEndedSessions(
      client,
      userId && sessionId ? { userId, sessionId } : null
    )
  }, [client, settled, userId, sessionId])
  // Who was signed in, with what access, the last time this looked.
  const seen = useRef<SignedInAccess | null | undefined>(undefined)
  useEffect(() => {
    if (!settled) return
    const now = userId && access ? { userId, access } : null
    if (seen.current !== undefined) forgetOldAccess(client, seen.current, now)
    seen.current = now
  }, [client, settled, userId, access])
  return null
}

export type AccountQueryOptions<T> = Omit<
  UseQueryOptions<T, Error, T>,
  'queryKey' | 'queryFn' | 'staleTime' | 'gcTime' | 'enabled' | 'meta'
> & {
  enabled?: boolean
  /** Tells apart reads of one path that must not share data. */
  key?: readonly unknown[]
  /** The message for a refusal that gives no reason. */
  fallback?: string
  /** Keep the whole answer rather than its `data`. */
  whole?: boolean
}

/**
 * Reads `path` for the signed-in session, and only while there is one. Each
 * session has its own data, kept as `ACCOUNT_DATA` says.
 */
export function useAccountQuery<T>(
  name: string,
  path: string,
  {
    enabled = true,
    key = [],
    fallback,
    whole,
    ...options
  }: AccountQueryOptions<T> = {}
) {
  const scope = useSessionScope()
  return useQuery({
    ...options,
    ...ACCOUNT_DATA,
    queryKey: accountKey(name, scope, path, ...key),
    queryFn: ({ signal }) => apiRequest<T>(path, { signal, fallback, whole }),
    enabled: !!scope && enabled,
  })
}

/**
 * For a page that keeps its own copy of some account data: the copy it had
 * when last left (`kept`), to draw at once while it reads the data again,
 * and `keep` to update that copy. Kept like `ACCOUNT_DATA`.
 */
export function useKeptAccountData<T>(name: string) {
  const client = useQueryClient()
  const scope = useSessionScope()
  const kept = scope
    ? client.getQueryData<T>(accountKey(name, scope))
    : undefined
  const keep = useCallback(
    (value: T) => {
      if (!scope) return
      client.setQueryDefaults([name], ACCOUNT_DATA)
      client.setQueryData(accountKey(name, scope), value)
    },
    [client, name, scope]
  )
  return { kept, keep }
}

/** Reads every open query of this name again; resolves once they have loaded. */
export function useAccountRefresh(name: string) {
  const client = useQueryClient()
  const scope = useSessionScope()
  return useCallback(
    () => client.invalidateQueries({ queryKey: accountKey(name, scope) }),
    [client, name, scope]
  )
}
