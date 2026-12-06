import { type FlareConfig, getConfig } from '@/lib/config'
import { HttpError } from '@/lib/http/errors'

import { FEATURE_NAMES, type Feature } from './index'

const verb = (feature: Feature) => (feature === 'folderSharing' ? 'is' : 'are')

/** Something new was asked of a feature the instance turned off. */
export class FeatureOffError extends HttpError {
  constructor(readonly feature: Feature) {
    super(
      403,
      `${FEATURE_NAMES[feature]} ${verb(feature)} turned off on this instance.`,
      {
        body: { code: 'feature_off', feature },
      }
    )
    this.name = 'FeatureOffError'
  }
}

/**
 * Refuses unless `feature` is on. Called where something new is made or
 * published: viewing, unsharing and deleting are never refused. It applies to
 * administrators too, since the switch is the instance's, not a permission.
 */
export async function assertFeature(
  feature: Feature,
  config?: FlareConfig
): Promise<void> {
  const { features } = (config ?? (await getConfig())).settings.general
  if (!features[feature]) throw new FeatureOffError(feature)
}
