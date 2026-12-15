'use client'

import { useState } from 'react'

import { apiRequest } from '@/lib/client/request'

import { useAccountRefresh } from '@/hooks/use-account-query'
import { useToast } from '@/hooks/use-toast'

import { UPLOAD_PROFILES } from '../upload-profiles/profile-picker'

/** What a command that gives no reason fails with. */
const COMMAND_FAILED = 'Couldn’t save the integration. Try again.'

/** Sends one command to the account's integrations; rejects with the reason. */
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

export const failureReason = (error: unknown, fallback = COMMAND_FAILED) =>
  error instanceof Error ? error.message : fallback

/** Reads the lists again after a command. */
export type Refresh = () => Promise<unknown>

/**
 * Reads the integrations again, and the upload profiles with them: each
 * profile lists the connections that use it.
 */
export function useRefreshAfter(refresh: Refresh): Refresh {
  const profilesChanged = useAccountRefresh(UPLOAD_PROFILES)
  return () => Promise.all([refresh(), profilesChanged()])
}

/**
 * Runs a dialog's command, busy until it ends. Resolves to why it was
 * refused, for the dialog to show, or to nothing when it went through.
 */
export function whileBusy(
  dialog: { onBusyChange: (busy: boolean) => void },
  work: () => Promise<void>,
  fallback: string
): Promise<string> {
  dialog.onBusyChange(true)
  return work()
    .then(
      () => '',
      (reason: unknown) => failureReason(reason, fallback)
    )
    .finally(() => dialog.onBusyChange(false))
}

/** Runs a command from a row, saying how it went in a toast. */
export type Run = (
  command: Record<string, unknown>,
  /** What to say once it is done. */
  done: string
) => Promise<boolean>

/**
 * Commands that need no form (pause, test, retry, delete): one at a time,
 * with the outcome in a toast. `busy` is true while one runs.
 */
export function useRun(refresh: Refresh): { busy: boolean; run: Run } {
  const { toast } = useToast()
  const [busy, setBusy] = useState(false)
  function run(command: Record<string, unknown>, done: string) {
    setBusy(true)
    return sendCommand(command)
      .then(
        () => null,
        (error: unknown) => failureReason(error)
      )
      .then(async (failed) => {
        if (failed) toast({ title: failed, variant: 'destructive' })
        else toast({ title: done })
        await refresh()
        return !failed
      })
      .finally(() => setBusy(false))
  }
  return { busy, run }
}
