'use client'

import { type Ref, useId } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { UploadSettingsEditor } from '@/components/upload/upload-settings-editor'
import { useUploadAbilities } from '@/components/upload/use-upload-options'

import { DEFAULT_PROFILE_NAME } from '@/lib/client/upload-settings'
import { CONNECTION_NAME_MAX_LENGTH } from '@/lib/integrations/limits'
import type { EffectiveUploadSettings } from '@/lib/uploads/choices'

import { type ConnectionSettings, boundProfile } from './connection-model'
import { TokenLifetime } from './token-lifetime'
import type { Snapshot, Token } from './types'

/** Brings what a choice just added, or a refusal, into view. */
const reveal = (element: HTMLElement | null) =>
  element?.scrollIntoView({ block: 'nearest' })

/** What a form says when it is sent without a name. */
export const NO_NAME = 'Enter a name.'

/**
 * Why a command was refused: one line under the fields, beside the button
 * that sent it, like the app's other form dialogs.
 */
export function FormError({ error }: { error: string }) {
  if (!error) return null
  return (
    <p
      ref={reveal}
      role="alert"
      className="text-pretty text-sm text-destructive"
    >
      {error}
    </p>
  )
}

export function NameField({
  value,
  onChange,
  placeholder,
  disabled,
  inputRef,
}: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  disabled?: boolean
  inputRef?: Ref<HTMLInputElement>
}) {
  const id = useId()
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>Name</Label>
      <Input
        ref={inputRef}
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        required
        maxLength={CONNECTION_NAME_MAX_LENGTH}
        disabled={disabled}
        autoComplete="off"
      />
    </div>
  )
}

/**
 * What the connection's uploads get: the Upload page's chips, starting from
 * a profile.
 *
 * A role that cannot list upload profiles cannot read what a profile sets,
 * so a connection that starts from one shows that profile's name in place
 * of the chips, with the one thing such a role can do about it: go back to
 * the Default.
 */
export function UploadSettingsField({
  value,
  onChange,
  base,
  profiles,
  disabled,
  revealed = false,
}: {
  value: ConnectionSettings
  onChange: (value: ConnectionSettings) => void
  /** What the settings start from, for a role that cannot list profiles. */
  base?: EffectiveUploadSettings
  /** The profiles that exist, by name. */
  profiles: Snapshot['profiles']
  disabled?: boolean
  /** The field appears because of a choice above it; bring it into view. */
  revealed?: boolean
}) {
  const id = useId()
  const can = useUploadAbilities()
  const unread = can.chooseProfile ? null : boundProfile(value, profiles)
  return (
    <div
      ref={revealed ? reveal : undefined}
      role="group"
      aria-labelledby={id}
      className="space-y-2"
    >
      <p id={id} className="text-sm font-semibold leading-snug">
        Upload settings
      </p>
      {unread ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 break-words text-sm text-muted-foreground">
            {unread.name} profile
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => onChange({ ...value, profileId: null })}
          >
            Use the {DEFAULT_PROFILE_NAME}
          </Button>
        </div>
      ) : (
        <UploadSettingsEditor
          value={value}
          onChange={(next) =>
            onChange({
              profileId: next.profileId ?? null,
              options: next.options,
            })
          }
          withProfile
          base={base}
          disabled={disabled}
        />
      )}
    </div>
  )
}

export function ExpiryField({
  value,
  onChange,
  scopes,
  token,
  disabled,
}: {
  value: string
  onChange: (value: string) => void
  scopes: readonly string[]
  /** The token being edited; left out for a new one. */
  token?: Pick<Token, 'expiresAt' | 'scopes'>
  disabled?: boolean
}) {
  const id = useId()
  return (
    <div className="space-y-2">
      {/* Says what expires: the upload settings above have an expiry of
          their own, the files'. */}
      <Label htmlFor={id}>Token expires</Label>
      <TokenLifetime
        id={id}
        value={value}
        onChange={onChange}
        scopes={scopes}
        token={token}
        disabled={disabled}
      />
    </div>
  )
}
