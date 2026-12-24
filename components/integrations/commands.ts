import { useState } from 'react'

import { apiRequest } from '@/lib/client/request'

import { useAccountRefresh } from '@/hooks/use-account-query'
import { useToast } from '@/hooks/use-toast'

import { UPLOAD_PROFILES } from '../upload-profiles/profile-picker'

const COMMAND_FAILED = 'Couldn’t save the integration. Try again.'

/** Rejects with the server's reason, or with `fallback` when it gives none. */
export function sendCommand<T = unknown>(
  command: Record<string, unknown>,
  fallback = COMMAND_FAILED
) {
  return apiRequest<T>('/api/integrations', {
    body: command,
    fallback,
    whole: true,
  })
}

export type Refresh = () => Promise<unknown>

/**
 * Reads the integrations again, and the upload profiles with them: each
 * profile lists the connections that use it.
 */
export function useRefreshAfter(refresh: Refresh): Refresh {
  const profilesChanged = useAccountRefresh(UPLOAD_PROFILES)
  return () => Promise.all([refresh(), profilesChanged()])
}

/** Runs a dialog's command, busy until it ends, and shows why it was refused. */
export async function runInDialog(
  dialog: { onBusyChange: (busy: boolean) => void },
  onError: (error: string) => void,
  work: () => Promise<void>
) {
  onError('')
  dialog.onBusyChange(true)
  try {
    await work()
  } catch (error) {
    onError((error as Error).message)
  } finally {
    dialog.onBusyChange(false)
  }
}

export type Run = (
  command: Record<string, unknown>,
  /** What to say once it is done. */
  done: string
) => Promise<void>

/**
 * Commands that need no form (pause, test, retry, delete): one at a time,
 * with the outcome in a toast. `busy` is true while one runs.
 */
export function useRun(refresh: Refresh): { busy: boolean; run: Run } {
  const { toast } = useToast()
  const [busy, setBusy] = useState(false)
  async function run(command: Record<string, unknown>, done: string) {
    setBusy(true)
    try {
      await sendCommand(command)
      toast({ title: done })
    } catch (error) {
      toast({ title: (error as Error).message, variant: 'destructive' })
    }
    await refresh()
    setBusy(false)
  }
  return { busy, run }
}
