'use client'

import { NativeSelect } from '@/components/ui/native-select'

import { holdsAdminScope } from '@/lib/integrations/bearer-routes'

import { expiryChoices } from './connection-model'
import {
  ADMIN_EXPIRY_REASON,
  ADMIN_LIFETIME_REASON,
  allowedLifetime,
  shortDate,
} from './shared'
import type { Token } from './types'

/**
 * When a token expires, for every token form. A new token picks a lifetime
 * from now. One being edited (`token`) starts on the expiry it has, sent as
 * `KEEP_EXPIRY`, and can pick a lifetime from now instead.
 *
 * While an administration scope is held, what the server would refuse cannot
 * be picked: a new token's longer lifetimes (one already chosen shows, and is
 * sent, as the longest allowed), and any expiry later than an existing
 * token's own. Labelled by the caller's `Label` for `id`.
 */
export function TokenLifetime({
  id,
  value,
  onChange,
  scopes,
  token,
  disabled,
}: {
  id: string
  /** The choice, as `expiryChoices` lists it. */
  value: string
  onChange: (value: string) => void
  /** The permissions ticked in the form. */
  scopes: readonly string[]
  /** The token being edited; left out for a new one. */
  token?: Pick<Token, 'expiresAt' | 'scopes'>
  disabled?: boolean
}) {
  const choices = expiryChoices({ token, scopes, formatDate: shortDate })
  const reason = token
    ? holdsAdminScope(token.scopes) && token.expiresAt
      ? ADMIN_EXPIRY_REASON
      : null
    : holdsAdminScope(scopes)
      ? ADMIN_LIFETIME_REASON
      : null
  return (
    <>
      <NativeSelect
        id={id}
        // A full-height target on touch screens, like the fields around it.
        data-flare-control=""
        value={token ? value : allowedLifetime(value, holdsAdminScope(scopes))}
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
    </>
  )
}
