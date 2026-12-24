import { Card } from '@/components/ui/card'
import { ProfileManager } from '@/components/upload-profiles/profile-manager'

import { usePermissions } from '@/hooks/use-permissions'

/** Profile › Uploads: the Default, then the saved profiles, in one card. */
export function UploadsSection() {
  const { can } = usePermissions()
  if (!can('uploadProfiles.manage'))
    return (
      <p className="text-sm text-muted-foreground">
        Your role can’t change upload settings.
      </p>
    )
  return (
    <Card id="upload-profiles" className="scroll-mt-28 p-4 sm:p-6">
      <ProfileManager />
    </Card>
  )
}
