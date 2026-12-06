import type { FlareConfig } from '@/lib/config'
import type { Permission } from '@/lib/permissions/catalog'

/** Parts of Flare an instance can turn off, in the order Settings lists them. */
export const FEATURES = [
  'pastes',
  'shortLinks',
  'folderSharing',
  'webhooks',
] as const

export type Feature = (typeof FEATURES)[number]

export const FEATURE_NAMES: Record<Feature, string> = {
  pastes: 'Pastes',
  shortLinks: 'Short links',
  folderSharing: 'Folder sharing',
  webhooks: 'Webhooks',
}

/**
 * The permission that makes new things of each feature. Role rows keep it
 * whether the feature is on or off.
 */
export const FEATURE_PERMISSION: Record<Feature, Permission> = {
  pastes: 'pastes.create',
  shortLinks: 'links.create',
  folderSharing: 'folders.share',
  webhooks: 'webhooks.manage',
}

type Features = FlareConfig['settings']['general']['features']

/**
 * The permissions pages treat as missing because their feature is off.
 * Webhooks keep theirs: the list stays, with Pause and Delete, and the
 * Integrations panel hides the rest itself.
 */
export function switchedOffPermissions(features: Features): Permission[] {
  return FEATURES.filter(
    (feature) => feature !== 'webhooks' && !features[feature]
  ).map((feature) => FEATURE_PERMISSION[feature])
}
