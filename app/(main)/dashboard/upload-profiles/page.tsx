import { redirect } from 'next/navigation'

import { getPageSession } from '@/lib/auth/page-session'
import { SIGN_IN_PATH } from '@/lib/auth/sign-in'

/** The old address of the upload profiles, which are a card on Profile now. */
export default async function UploadProfilesPage() {
  const session = await getPageSession()
  if (!session?.user) redirect(SIGN_IN_PATH)
  redirect('/dashboard/profile?section=uploads#upload-profiles')
}
