'use client'

import type { User } from '@/types/components/profile'

import { Card } from '@/components/ui/card'
import { ProfileManager } from '@/components/upload-profiles/profile-manager'

import { usePermissions } from '@/hooks/use-permissions'

/**
 * Profile › Uploads: how this account's uploads behave. One card: the
 * Default, then the saved profiles. A role that can edit its account but
 * has no upload profiles gets the Default alone, with the settings the
 * account itself holds.
 */
export function UploadsSection({
  user,
  onUpdate,
}: {
  user: User
  /** The account changed: read the page's data again. */
  onUpdate: () => void
}) {
  const { can } = usePermissions()
  if (!can('uploadProfiles.manage') && !can('profile.update'))
    return (
      <p className="text-sm text-muted-foreground">
        Your role can’t change upload settings.
      </p>
    )
  return (
    <Card id="upload-profiles" className="scroll-mt-28 p-4 sm:p-6">
      <ProfileManager account={user} onAccountSaved={onUpdate} />
    </Card>
  )
}
