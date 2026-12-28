import { resourceContract } from '@/lib/utils/route-helpers'

export const tagRoutes = resourceContract(
  'You already have a tag with that name.',
  'The tag or file is no longer available.',
  'Invalid tag.',
  'Unable to update tags. Please try again.'
)
