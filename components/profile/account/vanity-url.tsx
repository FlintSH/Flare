'use client'

import { useState } from 'react'

import { ProfileAccountProps } from '@/types/components/profile'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

import { updateProfile } from '@/lib/client/profile'
import { errorMessage } from '@/lib/client/request'
import {
  VANITY_ID_MAX_LENGTH,
  vanityIdDraft,
} from '@/lib/users/public-id-rules'

import { useToast } from '@/hooks/use-toast'

/** The name that stands in for the account's ID in its file links. */
export function VanityUrl({ user, onUpdate }: ProfileAccountProps) {
  const { toast } = useToast()
  const [isLoading, setIsLoading] = useState(false)
  const [vanityId, setVanityId] = useState(user.vanityId || '')
  const [error, setError] = useState<string | null>(null)

  const save = async (next: string | null, failure: string) => {
    setIsLoading(true)
    setError(null)
    try {
      await updateProfile({ vanityId: next }, failure)
      if (!next) setVanityId('')
      onUpdate()
      toast({ title: next ? 'Vanity URL saved' : 'Vanity URL removed' })
    } catch (cause) {
      setError(errorMessage(cause, failure))
    }
    setIsLoading(false)
  }

  return (
    <div id="vanity-url" className="scroll-mt-28 space-y-3">
      <div className="min-w-0 space-y-1">
        <Label htmlFor="vanity-id">Vanity URL</Label>
        <p className="text-pretty text-sm text-muted-foreground">
          Use a name instead of your ID in file links like{' '}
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
            id="vanity-id"
            value={vanityId}
            onChange={(e) => {
              setVanityId(vanityIdDraft(e.target.value))
              setError(null)
            }}
            placeholder={`e.g. ${user.name?.toLowerCase().replace(/[^a-z0-9-]/g, '-') || 'my-name'}`}
            maxLength={VANITY_ID_MAX_LENGTH}
            disabled={isLoading}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'vanity-id-error' : undefined}
          />
          {error && (
            <p id="vanity-id-error" className="mt-1 text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
        {/* A field's submit button is the filled default, like Shorten on
            Links. */}
        <Button
          type="button"
          disabled={isLoading || vanityId === (user.vanityId || '')}
          onClick={() =>
            save(
              vanityId.trim() || null,
              'Couldn’t save the vanity URL. Try again.'
            )
          }
        >
          {isLoading ? 'Saving…' : 'Save'}
        </Button>
        {user.vanityId && (
          <Button
            type="button"
            variant="ghost"
            disabled={isLoading}
            onClick={() =>
              save(null, 'Couldn’t remove the vanity URL. Try again.')
            }
          >
            Clear
          </Button>
        )}
      </div>
    </div>
  )
}
