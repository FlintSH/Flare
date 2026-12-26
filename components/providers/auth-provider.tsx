import { useEffect } from 'react'

import { SessionProvider, announceSession } from '@/lib/auth/client'
import type { Session } from '@/lib/auth/server'

import { ForgetEndedSessions } from '@/hooks/use-account-query'

/**
 * `session` is the server's answer for the page, so the first paint already
 * knows who is signed in. Without one, the browser asks for it.
 */
export function AuthProvider({
  session,
  children,
}: {
  session?: Session | null
  children: React.ReactNode
}) {
  useEffect(() => {
    // Without it, a tab stays on the old account after a sign-in in another.
    if (session !== undefined) announceSession(session)
  }, [session])
  return (
    <SessionProvider session={session}>
      <ForgetEndedSessions />
      {children}
    </SessionProvider>
  )
}
