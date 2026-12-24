import type { ExpiryAction } from '@/types/events'

import type { AppearanceDocument } from '@/lib/customization/schema'
import type { PersonalEmbed } from '@/lib/embeds/schema'
import type { PROFILE_SECTIONS } from '@/lib/preferences/navigation'
import type { UploadProfileOptions } from '@/lib/uploads/schema'

export interface User {
  id: string
  name: string | null
  email: string | null
  image: string | null
  storageUsed: number
  roles: import('@/lib/permissions/catalog').RoleSummary[]
  permissions: string[]
  randomizeFileUrls: boolean
  urlId: string
  vanityId: string | null
  fileCount: number
  shortUrlCount: number
  defaultFileExpiration: 'DISABLED' | 'HOUR' | 'DAY' | 'WEEK' | 'MONTH' | null
  defaultFileExpirationAction: ExpiryAction | null
}

export interface ProfileClientProps {
  user: User
  quotasEnabled: boolean
  formattedQuota: string
  formattedUsed: string
  usagePercentage: number
  initialSection: (typeof PROFILE_SECTIONS)[number]
  initialEmbed: PersonalEmbed
  /** The published instance appearance that embeds are written from. */
  appearance: Pick<AppearanceDocument, 'brand' | 'sharing'>
  /** This person manages invites in Users › Invites, so Profile has none. */
  invitesInUsers: boolean
  /** What an upload that picks nothing gets, for roles that can't list profiles. */
  uploadBase?: Required<UploadProfileOptions>
}

export interface ProfileStorageProps {
  quotasEnabled: boolean
  formattedQuota: string
  formattedUsed: string
  usagePercentage: number
  fileCount: number
  shortUrlCount: number
}

export interface ProfileAccountProps {
  user: User
  onUpdate: () => void
}

export interface ProfileSecurityProps {
  onUpdate: () => void
}

export interface UploadToken {
  uploadToken: string | null
  isLoadingToken: boolean
  showToken: boolean
  setShowToken: (show: boolean) => void
  handleLoadToken: () => Promise<void>
  handleRefreshToken: () => Promise<void>
}
