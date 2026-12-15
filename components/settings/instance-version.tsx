'use client'

import { useEffect, useState } from 'react'

import type { BuildInfo, UpdateInfo } from '@/types/dto/updates'
import { ArrowUpRight, RefreshCw } from 'lucide-react'

import { Button } from '@/components/ui/button'

import { apiRequest } from '@/lib/client/request'

type UpdateCheck = { ok: true; data: UpdateInfo } | { ok: false }

async function requestUpdateInfo(signal?: AbortSignal): Promise<UpdateCheck> {
  try {
    const data = await apiRequest<UpdateInfo>('/api/updates/check', {
      signal,
      whole: true,
    })
    return { ok: true, data }
  } catch {
    return { ok: false }
  }
}

export function InstanceVersion({ buildInfo }: { buildInfo: BuildInfo }) {
  const isRolling = buildInfo.channel === 'rolling'
  const [isChecking, setIsChecking] = useState(isRolling)
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null)
  const [error, setError] = useState<string | null>(null)

  const applyCheck = (result: UpdateCheck) => {
    setUpdateInfo(result.ok ? result.data : null)
    setError(result.ok ? null : 'Update check failed. Try again.')
    setIsChecking(false)
  }

  const checkForUpdates = () => {
    setIsChecking(true)
    setError(null)
    void requestUpdateInfo().then(applyCheck)
  }

  // Rolling builds check once on mount; the initial state already shows the
  // check as running.
  useEffect(() => {
    if (!isRolling) return
    const controller = new AbortController()
    void requestUpdateInfo(controller.signal).then((result) => {
      if (!controller.signal.aborted) applyCheck(result)
    })
    return () => controller.abort()
  }, [isRolling])

  return (
    <div className="space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
            <span className="font-medium tabular-nums">
              Flare {buildInfo.version}
            </span>
            {isRolling && (
              <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-muted-foreground">
                Rolling
                <span className="flex items-baseline gap-2">
                  <span aria-hidden="true">·</span>
                  {buildInfo.commitSha && buildInfo.commitUrl ? (
                    <a
                      href={buildInfo.commitUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={`Based on commit ${buildInfo.commitSha}`}
                      aria-label={`View source commit ${buildInfo.commitSha}`}
                      className="font-mono underline decoration-border underline-offset-4 transition-colors hover:text-foreground"
                    >
                      {buildInfo.commitSha.slice(0, 7)}
                    </a>
                  ) : (
                    'Commit unavailable'
                  )}
                </span>
              </span>
            )}
          </div>
          {isRolling && (
            <p className="text-xs leading-relaxed text-muted-foreground">
              Pre-release. May be unstable or break.
            </p>
          )}
        </div>
        {/* Raised so its label shares the version's baseline (12px text
            centred in 28px against 14px text on a 20px line). */}
        <Button
          variant="ghost"
          size="sm"
          className="-mr-2 -mt-[3px] h-7 shrink-0 gap-1.5 px-2 text-xs text-muted-foreground"
          onClick={checkForUpdates}
          disabled={isChecking}
          aria-label="Check for updates"
          title="Check for updates"
        >
          <RefreshCw
            className={`h-3.5 w-3.5${isChecking ? ' animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span className="hidden sm:inline">
            {isChecking ? 'Checking…' : 'Check for updates'}
          </span>
        </Button>
      </div>
      <div
        role="status"
        className="text-xs leading-relaxed text-muted-foreground"
      >
        <UpdateStatus
          isChecking={isChecking}
          error={error}
          updateInfo={updateInfo}
          isRolling={isRolling}
        />
      </div>
    </div>
  )
}

function UpdateStatus({
  isChecking,
  error,
  updateInfo,
  isRolling,
}: {
  isChecking: boolean
  error: string | null
  updateInfo: UpdateInfo | null
  isRolling: boolean
}) {
  if (isChecking) return 'Checking for updates…'
  if (error) return error
  if (!updateInfo?.hasUpdate || !updateInfo.releaseUrl)
    return updateInfo?.message
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <a
        href={updateInfo.releaseUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 font-medium text-foreground underline decoration-border underline-offset-4 transition-colors hover:decoration-foreground"
      >
        {isRolling
          ? 'Update available'
          : `Update available: ${updateInfo.latestVersion}`}
        <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
      </a>
      {isRolling &&
        updateInfo.latestCommitSha &&
        updateInfo.latestCommitUrl && (
          <span className="inline-flex items-baseline gap-2">
            <span aria-hidden="true">·</span>
            <a
              href={updateInfo.latestCommitUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={`Update to commit ${updateInfo.latestCommitSha}`}
              aria-label={`View available update commit ${updateInfo.latestCommitSha}`}
              className="font-mono underline decoration-border underline-offset-4 transition-colors hover:text-foreground"
            >
              {updateInfo.latestCommitSha.slice(0, 7)}
            </a>
          </span>
        )}
    </div>
  )
}
