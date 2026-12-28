import { resourceContract } from '@/lib/utils/route-helpers'

export const folderRoutes = resourceContract(
  'A folder with that name already exists here.',
  'The folder or file is no longer available.',
  'Invalid folder.',
  'Unable to update folders. Please try again.'
)
