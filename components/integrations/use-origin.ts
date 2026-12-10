'use client'

import { useSyncExternalStore } from 'react'

const unchanging = () => () => {}

/** Where this page was opened; empty on the server. */
export function useOrigin() {
  return useSyncExternalStore(
    unchanging,
    () => window.location.origin,
    () => ''
  )
}

/** Where agents connect: the configured address, or this page's own. */
export const mcpAddress = (mcp: { url: string | null }, origin: string) =>
  mcp.url ?? `${origin}/api/mcp`
