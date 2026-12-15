'use client'

import { ProfileStorageProps } from '@/types/components/profile'
import { LinkIcon } from 'lucide-react'

import { Icons } from '@/components/shared/icons'
import { Progress } from '@/components/ui/progress'

import { cn } from '@/lib/utils'

type Level = 'critical' | 'low' | 'ok'

const BAR: Record<Level, string> = {
  critical: '[&>div]:bg-destructive-fill',
  low: '[&>div]:bg-warning',
  ok: '[&>div]:bg-primary',
}
const TEXT: Record<Level, string> = {
  critical: 'text-destructive',
  low: 'text-warning',
  ok: 'text-muted-foreground',
}

function usageLevel(percentage: number): Level {
  if (percentage > 90) return 'critical'
  if (percentage > 75) return 'low'
  return 'ok'
}

export function ProfileStorage({
  quotasEnabled,
  formattedQuota,
  formattedUsed,
  usagePercentage,
  fileCount,
  shortUrlCount,
}: ProfileStorageProps) {
  return (
    <div className="space-y-4">
      <div className="space-y-4">
        {quotasEnabled ? (
          <QuotaUsage
            formattedQuota={formattedQuota}
            formattedUsed={formattedUsed}
            usagePercentage={usagePercentage}
          />
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border bg-muted/30 p-4">
            <div className="flex flex-col">
              <span className="text-lg font-medium tabular-nums">
                {formattedUsed}
              </span>
              <span className="text-sm text-muted-foreground">Used</span>
            </div>
            <div className="flex items-center text-muted-foreground">
              <Icons.infinity className="h-5 w-5" />
              <span className="ml-2 text-sm">Uncapped storage</span>
            </div>
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="flex items-center justify-between rounded-xl border bg-muted/30 p-4">
            <div className="flex flex-col">
              <span className="text-lg font-medium tabular-nums">
                {fileCount.toLocaleString('en-US')}
              </span>
              <span className="text-sm text-muted-foreground">Files</span>
            </div>
            <Icons.file className="h-5 w-5 text-muted-foreground" />
          </div>
          <div className="flex items-center justify-between rounded-xl border bg-muted/30 p-4">
            <div className="flex flex-col">
              <span className="text-lg font-medium tabular-nums">
                {shortUrlCount.toLocaleString('en-US')}
              </span>
              <span className="text-sm text-muted-foreground">Short links</span>
            </div>
            {/* The navigation's Links icon; Copy means "copy" elsewhere. */}
            <LinkIcon
              className="h-5 w-5 text-muted-foreground"
              aria-hidden="true"
            />
          </div>
        </div>
      </div>
    </div>
  )
}

function QuotaUsage({
  formattedQuota,
  formattedUsed,
  usagePercentage,
}: Pick<
  ProfileStorageProps,
  'formattedQuota' | 'formattedUsed' | 'usagePercentage'
>) {
  const level = usageLevel(usagePercentage)
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <div className="flex flex-col">
          <span className="text-lg font-medium tabular-nums">
            {formattedUsed}
          </span>
          <span className="text-sm text-muted-foreground">Used</span>
        </div>
        <div className="flex flex-col text-right">
          <span className="text-lg font-medium tabular-nums">
            {formattedQuota}
          </span>
          <span className="text-sm text-muted-foreground">Your limit</span>
        </div>
      </div>

      <div>
        <Progress
          value={Math.min(100, Math.max(0, usagePercentage))}
          aria-label="Storage used"
          className={cn('h-3', BAR[level])}
        />
        <div className="flex items-center justify-between mt-1.5">
          {level !== 'ok' && (
            <div className={cn('flex items-center gap-2 text-sm', TEXT[level])}>
              <Icons.alertCircle className="h-4 w-4" />
              <span>
                {level === 'critical'
                  ? 'Storage space is critically low'
                  : 'Storage space is getting low'}
              </span>
            </div>
          )}
          <span className={cn('text-sm font-medium tabular-nums', TEXT[level])}>
            {usagePercentage.toFixed(1)}% used
          </span>
        </div>
      </div>
    </div>
  )
}
