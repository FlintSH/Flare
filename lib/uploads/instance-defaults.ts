import type { FlareConfig } from '@/lib/config'
import { prisma } from '@/lib/database/prisma'

/**
 * How many accounts leave every upload default to the instance, of all
 * accounts. Settings shows it beside the instance's defaults, so an
 * administrator sees how many people a change reaches.
 */
export async function uploadDefaultsFollowers() {
  const [following, total] = await Promise.all([
    prisma.user.count({
      where: {
        randomizeFileUrls: null,
        defaultFileExpiration: null,
        defaultFileExpirationAction: null,
        defaultFileVisibility: null,
      },
    }),
    prisma.user.count(),
  ])
  return { following, total }
}

type UploadDefaults =
  FlareConfig['settings']['general']['storage']['uploadDefaults']

const LENGTHS = {
  HOUR: 'an hour',
  DAY: 'a day',
  WEEK: 'a week',
  MONTH: 'a month',
} as const

/**
 * The instance's upload defaults in one line, as the Everyone role shows
 * them: "Public, original names, kept until deleted" or "Private, random
 * names, deleted after a week".
 */
export function describeUploadDefaults(defaults: UploadDefaults): string {
  const visibility = defaults.visibility === 'PRIVATE' ? 'Private' : 'Public'
  const names = defaults.randomizeFileUrls ? 'random names' : 'original names'
  const expiry =
    defaults.expiration === 'DISABLED'
      ? 'kept until deleted'
      : `${defaults.expiryAction === 'SET_PRIVATE' ? 'made private' : 'deleted'} after ${LENGTHS[defaults.expiration]}`
  return `${visibility}, ${names}, ${expiry}`
}
