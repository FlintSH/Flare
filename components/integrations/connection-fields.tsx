import { type Ref, useId } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { UploadSettingsEditor } from '@/components/upload/upload-settings-editor'
import { useUploadAbilities } from '@/components/upload/use-upload-options'

import { DEFAULT_PROFILE_NAME } from '@/lib/client/upload-settings'
import { holdsAdminScope } from '@/lib/integrations/bearer-routes'
import { CONNECTION_NAME_MAX_LENGTH } from '@/lib/integrations/limits'
import type { EffectiveUploadSettings } from '@/lib/uploads/choices'

import {
  type ConnectionSettings,
  boundProfile,
  expiryChoices,
} from './connection-model'
import {
  ADMIN_EXPIRY_REASON,
  ADMIN_LIFETIME_REASON,
  allowedLifetime,
  shortDate,
} from './shared'
import type { Snapshot, Token } from './types'

/** Brings what a choice just added, or a refusal, into view. */
const reveal = (element: HTMLElement | null) =>
  element?.scrollIntoView({ block: 'nearest' })

export const NO_NAME = 'Enter a name.'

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
 * What the connection's uploads get, as the Upload page's chips. A role that
 * cannot list upload profiles cannot read what one sets, so a connection that
 * starts from a profile shows its name instead, with a way back to the Default.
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

/**
 * When a token expires. A new one picks a lifetime from now. One being edited
 * (`token`) starts on the expiry it has, sent as `KEEP_EXPIRY`. What the
 * server would refuse for an administration scope cannot be picked.
 */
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
  const choices = expiryChoices({ token, scopes, formatDate: shortDate })
  const admin = holdsAdminScope(scopes)
  const reason = token
    ? holdsAdminScope(token.scopes) && token.expiresAt
      ? ADMIN_EXPIRY_REASON
      : null
    : admin
      ? ADMIN_LIFETIME_REASON
      : null
  return (
    <div className="space-y-2">
      {/* Says what expires: the upload settings above have an expiry of
          their own, the files'. */}
      <Label htmlFor={id}>Token expires</Label>
      <NativeSelect
        id={id}
        // A full-height target on touch screens, like the fields around it.
        data-flare-control=""
        value={token ? value : allowedLifetime(value, admin)}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        aria-describedby={reason ? `${id}-limit` : undefined}
      >
        {choices.map((choice) => (
          <option
            key={choice.value}
            value={choice.value}
            disabled={choice.disabled}
          >
            {choice.label}
          </option>
        ))}
      </NativeSelect>
      {reason && (
        <p
          id={`${id}-limit`}
          className="text-pretty text-xs text-muted-foreground"
        >
          {reason}
        </p>
      )}
    </div>
  )
}
