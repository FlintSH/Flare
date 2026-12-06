import type {
  AppearanceDocument,
  PersonalAppearance,
} from '@/lib/customization/schema'
import type { PersonalEmbed } from '@/lib/embeds/schema'
import type { PROFILE_SECTIONS } from '@/lib/preferences/navigation'

export interface User {
  id: string
  name: string | null
  email: string | null
  image: string | null
  storageUsed: number
  roles: import('@/lib/permissions/catalog').RoleSummary[]
  permissions: string[]
  /** The account's own upload defaults; null follows the instance's. */
  randomizeFileUrls: boolean | null
  urlId: string
  vanityId: string | null
  fileCount: number
  shortUrlCount: number
  defaultFileExpiration: 'DISABLED' | 'HOUR' | 'DAY' | 'WEEK' | 'MONTH' | null
  defaultFileExpirationAction: 'DELETE' | 'SET_PRIVATE' | null
  defaultFileVisibility: 'PUBLIC' | 'PRIVATE' | null
  /** What the instance gives an account that leaves a default to it. */
  instanceUploadDefaults: {
    visibility: 'PUBLIC' | 'PRIVATE'
    expiration: 'DISABLED' | 'HOUR' | 'DAY' | 'WEEK' | 'MONTH'
    expiryAction: 'DELETE' | 'SET_PRIVATE'
    randomizeFileUrls: boolean
  }
}

export interface ProfileClientProps {
  user: User
  quotasEnabled: boolean
  formattedQuota: string
  formattedUsed: string
  usagePercentage: number
  /** The account's upload limits and where they come from, in one line. */
  limitsNote: string
  initialSection: (typeof PROFILE_SECTIONS)[number]
  initialPreference: PersonalAppearance
  initialEmbed: PersonalEmbed
  /** The published instance appearance that embeds are written from. */
  appearance: Pick<AppearanceDocument, 'brand' | 'sharing'>
}

export interface ProfileStorageProps {
  quotasEnabled: boolean
  formattedQuota: string
  formattedUsed: string
  usagePercentage: number
  limitsNote: string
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
