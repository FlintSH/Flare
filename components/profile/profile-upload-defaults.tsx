'use client'

import { useState } from 'react'

import { ProfileAccountProps } from '@/types/components/profile'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

import { type ProfilePatch, updateProfile } from '@/lib/client/profile'
import { VANITY_ID_MAX_LENGTH, vanityIdDraft } from '@/lib/users/public-id'

import { useToast } from '@/hooks/use-toast'

const VISIBILITY = { PUBLIC: 'Public', PRIVATE: 'Private' } as const
const NAMES = { ORIGINAL: 'Original name', RANDOM: 'Random' } as const
const EXPIRATIONS = {
  DISABLED: 'Never',
  HOUR: 'One hour',
  DAY: 'One day',
  WEEK: 'One week',
  MONTH: 'One month',
} as const
const EXPIRY_ACTIONS = {
  DELETE: 'Delete file',
  SET_PRIVATE: 'Set to private',
} as const

/** The Select value that stands for the instance's default. */
const INSTANCE = 'INSTANCE'

/**
 * One upload default: the account's own choice, or the instance's, which
 * the first option names so people see what they would get.
 */
function DefaultRow<Value extends string>({
  id,
  label,
  hint,
  value,
  instance,
  options,
  disabled,
  onChange,
}: {
  id: string
  label: string
  hint?: string
  value: Value | null
  instance: Value
  options: Record<Value, string>
  disabled: boolean
  onChange: (value: Value | null) => void
}) {
  return (
    <div className="flex flex-col gap-4 rounded-xl border bg-muted/30 p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 space-y-1">
        <Label htmlFor={id}>{label}</Label>
        {hint && (
          <p className="text-pretty text-sm text-muted-foreground">{hint}</p>
        )}
      </div>
      <div className="w-full sm:w-72 sm:shrink-0">
        <Select
          disabled={disabled}
          value={value ?? INSTANCE}
          onValueChange={(next) =>
            onChange(next === INSTANCE ? null : (next as Value))
          }
        >
          <SelectTrigger id={id}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={INSTANCE}>
              Instance default ({options[instance]})
            </SelectItem>
            {(Object.keys(options) as Value[]).map((option) => (
              <SelectItem key={option} value={option}>
                {options[option]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  )
}

export function ProfileUploadDefaults({ user, onUpdate }: ProfileAccountProps) {
  const instance = user.instanceUploadDefaults
  const { toast } = useToast()
  const [isLoading, setIsLoading] = useState(false)
  const [vanityId, setVanityId] = useState(user.vanityId || '')
  const [vanityError, setVanityError] = useState<string | null>(null)

  const handleValueChange = async (patch: ProfilePatch, notice: string) => {
    setIsLoading(true)
    try {
      await updateProfile(patch, 'Please try again.')

      onUpdate()

      toast({ title: notice })
    } catch (error) {
      toast({
        title: 'Couldn’t save',
        description:
          error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      })
    }
    setIsLoading(false)
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl border bg-muted/30 p-4">
        <div className="space-y-4">
          <div className="min-w-0 space-y-1">
            <Label htmlFor="vanity-url">Vanity URL</Label>
            <p className="text-pretty text-sm text-muted-foreground">
              Use a name instead of your ID in file links. Links look like{' '}
              {/* One chip: it moves to the next line whole, and only wraps
                  inside itself when it's longer than a line. */}
              <code className="inline-block max-w-full break-all rounded bg-muted px-1 py-0.5 text-xs">
                /{vanityId || user.urlId}/filename
              </code>
              .
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <div className="min-w-0 flex-1">
              <Input
                id="vanity-url"
                value={vanityId}
                onChange={(e) => {
                  setVanityId(vanityIdDraft(e.target.value))
                  setVanityError(null)
                }}
                placeholder={`e.g. ${user.name?.toLowerCase().replace(/[^a-z0-9-]/g, '-') || 'my-name'}`}
                maxLength={VANITY_ID_MAX_LENGTH}
                disabled={isLoading}
              />
              {vanityError && (
                <p className="text-sm text-destructive mt-1">{vanityError}</p>
              )}
            </div>
            {/* A field's submit button is the filled default, like
                Shorten on Links. */}
            <Button
              type="button"
              disabled={isLoading || vanityId === (user.vanityId || '')}
              onClick={async () => {
                setIsLoading(true)
                setVanityError(null)
                try {
                  const newVanityId = vanityId.trim() || null
                  await updateProfile(
                    { vanityId: newVanityId },
                    'Couldn’t save the vanity URL. Please try again.'
                  )
                  onUpdate()
                  toast({
                    title: newVanityId
                      ? 'Vanity URL saved'
                      : 'Vanity URL removed',
                  })
                } catch (error) {
                  setVanityError(
                    error instanceof Error
                      ? error.message
                      : 'Couldn’t save the vanity URL. Please try again.'
                  )
                }
                setIsLoading(false)
              }}
            >
              {isLoading ? 'Saving…' : 'Save'}
            </Button>
            {user.vanityId && (
              <Button
                type="button"
                variant="ghost"
                disabled={isLoading}
                onClick={async () => {
                  setIsLoading(true)
                  setVanityError(null)
                  try {
                    await updateProfile(
                      { vanityId: null },
                      'Couldn’t remove the vanity URL. Please try again.'
                    )
                    setVanityId('')
                    onUpdate()
                    toast({
                      title: 'Vanity URL removed',
                    })
                  } catch (error) {
                    setVanityError(
                      error instanceof Error
                        ? error.message
                        : 'Couldn’t remove the vanity URL. Please try again.'
                    )
                  }
                  setIsLoading(false)
                }}
              >
                Clear
              </Button>
            )}
          </div>
        </div>
      </div>

      <DefaultRow
        id="default-visibility"
        label="New uploads are"
        value={user.defaultFileVisibility}
        instance={instance.visibility}
        options={VISIBILITY}
        disabled={isLoading}
        onChange={(defaultFileVisibility) =>
          handleValueChange({ defaultFileVisibility }, 'Visibility updated')
        }
      />
      <DefaultRow
        id="randomize-urls"
        label="Names in links"
        hint="Random keeps the file’s name out of its link."
        value={
          user.randomizeFileUrls === null
            ? null
            : user.randomizeFileUrls
              ? 'RANDOM'
              : 'ORIGINAL'
        }
        instance={instance.randomizeFileUrls ? 'RANDOM' : 'ORIGINAL'}
        options={NAMES}
        disabled={isLoading}
        onChange={(names) =>
          handleValueChange(
            { randomizeFileUrls: names === null ? null : names === 'RANDOM' },
            'File URLs updated'
          )
        }
      />
      <DefaultRow
        id="default-expiry-time"
        label="Expire after"
        value={user.defaultFileExpiration}
        instance={instance.expiration}
        options={EXPIRATIONS}
        disabled={isLoading}
        onChange={(defaultFileExpiration) =>
          handleValueChange({ defaultFileExpiration }, 'Expiration updated')
        }
      />
      <DefaultRow
        id="default-expiry-action"
        label="When a file expires"
        value={user.defaultFileExpirationAction}
        instance={instance.expiryAction}
        options={EXPIRY_ACTIONS}
        disabled={isLoading}
        onChange={(defaultFileExpirationAction) =>
          handleValueChange(
            { defaultFileExpirationAction },
            'Expiration rule updated'
          )
        }
      />
    </div>
  )
}
