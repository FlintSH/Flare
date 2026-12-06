'use client'

import { useState } from 'react'

import Link from 'next/link'

import { Lock } from 'lucide-react'

import { pagePanelClassName } from '@/components/layout/page-header'
import { numberFieldClassName } from '@/components/shared/form-styles'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

import type { RoleLimitFields } from '@/lib/permissions/policy'

/** Everyone's limits in words, read from the instance settings. */
export interface EveryoneLimits {
  file: string
  storage: string
  /** The instance's defaults for new uploads, in one line. */
  uploads: string
}

const GB = 1024

/** A size kept in MB, typed as a number of MB or GB. */
function SizeInput({
  id,
  label,
  mb,
  onChange,
}: {
  id: string
  label: string
  mb: number
  onChange: (mb: number) => void
}) {
  const [unit, setUnit] = useState<'MB' | 'GB'>(
    mb >= GB && mb % GB === 0 ? 'GB' : 'MB'
  )
  const factor = unit === 'GB' ? GB : 1
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input
        id={id}
        aria-label={label}
        className={numberFieldClassName}
        type="number"
        inputMode="numeric"
        min={1}
        required
        value={Math.max(1, Math.round(mb / factor))}
        onChange={(event) => {
          const value = Number.parseInt(event.target.value)
          if (value > 0) onChange(value * factor)
        }}
      />
      <Select
        value={unit}
        onValueChange={(next: 'MB' | 'GB') => {
          setUnit(next)
          onChange(
            Math.max(1, Math.round(mb / factor)) * (next === 'GB' ? GB : 1)
          )
        }}
      >
        <SelectTrigger aria-label={`${label} unit`} className="w-20">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="MB">MB</SelectItem>
          <SelectItem value="GB">GB</SelectItem>
        </SelectContent>
      </Select>
    </div>
  )
}

type FileChoice = 'everyone' | 'size'
type StorageChoice = 'everyone' | 'unlimited' | 'size'

/**
 * A role's upload limits. Everyone's are instance settings, shown here and
 * changed under Settings › Storage. Another role either leaves a limit to
 * Everyone or sets its own, and only an administrator changes them.
 */
export function RoleLimits({
  limits,
  onChange,
  isEveryone,
  everyone,
  storageExempt,
  editable,
  canOpenSettings,
}: {
  limits: RoleLimitFields
  onChange: (limits: RoleLimitFields) => void
  isEveryone: boolean
  everyone: EveryoneLimits
  /** The permission that lifts this role's storage limit, if it grants one. */
  storageExempt: 'Administrator' | 'Bypass storage quota' | null
  editable: boolean
  canOpenSettings: boolean
}) {
  if (isEveryone)
    return (
      <section className={pagePanelClassName} aria-labelledby="limits-heading">
        <h2 id="limits-heading" className="text-base font-semibold">
          Uploads
        </h2>
        <dl className="mt-4 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
          <dt className="text-muted-foreground">Largest file</dt>
          <dd>{everyone.file}</dd>
          <dt className="text-muted-foreground">Storage</dt>
          <dd>{storageExempt ? 'No limit' : everyone.storage}</dd>
          <dt className="text-muted-foreground">New uploads</dt>
          <dd>{everyone.uploads}</dd>
        </dl>
        <p className="mt-4 text-sm text-muted-foreground">
          Another role can set its own limits, and each account its own defaults
          for new uploads.{' '}
          {canOpenSettings ? (
            <Link
              href="/dashboard/settings?section=storage#storage-quotas"
              className="text-foreground underline underline-offset-4"
            >
              Change them in Storage settings
            </Link>
          ) : (
            'They are changed in Storage settings.'
          )}
        </p>
      </section>
    )

  const file: FileChoice = limits.maxUploadMb === null ? 'everyone' : 'size'
  const storage: StorageChoice = limits.unlimitedStorage
    ? 'unlimited'
    : limits.storageQuotaMb === null
      ? 'everyone'
      : 'size'

  return (
    <section className={pagePanelClassName} aria-labelledby="limits-heading">
      <h2 id="limits-heading" className="text-base font-semibold">
        Upload limits
      </h2>
      <p className="mt-1 text-xs text-muted-foreground">
        For accounts with several roles that set a limit, the most generous one
        applies.
      </p>
      {!editable && (
        <Alert variant="info" role="status" className="mt-4">
          <Lock aria-hidden="true" />
          <AlertDescription>
            Only an administrator can change upload limits.
          </AlertDescription>
        </Alert>
      )}
      <fieldset disabled={!editable} className="mt-5 grid gap-5 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="role-file-limit">Largest file</Label>
          <Select
            value={file}
            onValueChange={(choice: FileChoice) =>
              onChange({
                ...limits,
                maxUploadMb: choice === 'size' ? 25 : null,
              })
            }
          >
            <SelectTrigger id="role-file-limit">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="everyone">
                Same as Everyone ({everyone.file})
              </SelectItem>
              <SelectItem value="size">Set a size</SelectItem>
            </SelectContent>
          </Select>
          {limits.maxUploadMb !== null && (
            <SizeInput
              id="role-file-size"
              label="Largest file size"
              mb={limits.maxUploadMb}
              onChange={(maxUploadMb) => onChange({ ...limits, maxUploadMb })}
            />
          )}
        </div>
        {storageExempt ? (
          <div className="space-y-2">
            <p className="text-sm font-medium">Storage</p>
            <p className="text-sm text-muted-foreground">
              No limit, because this role grants {storageExempt}.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            <Label htmlFor="role-storage-limit">Storage</Label>
            <Select
              value={storage}
              onValueChange={(choice: StorageChoice) =>
                onChange({
                  ...limits,
                  unlimitedStorage: choice === 'unlimited',
                  storageQuotaMb: choice === 'size' ? 10 * GB : null,
                })
              }
            >
              <SelectTrigger id="role-storage-limit">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="everyone">
                  Same as Everyone ({everyone.storage})
                </SelectItem>
                <SelectItem value="unlimited">Unlimited</SelectItem>
                <SelectItem value="size">Set a size</SelectItem>
              </SelectContent>
            </Select>
            {limits.storageQuotaMb !== null && !limits.unlimitedStorage && (
              <SizeInput
                id="role-storage-size"
                label="Storage per account"
                mb={limits.storageQuotaMb}
                onChange={(storageQuotaMb) =>
                  onChange({ ...limits, storageQuotaMb })
                }
              />
            )}
          </div>
        )}
      </fieldset>
    </section>
  )
}
