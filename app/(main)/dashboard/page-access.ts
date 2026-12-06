import { redirect } from 'next/navigation'

import {
  type DashboardPage,
  PROFILE_ITEM,
  canOpen,
} from '@/components/dashboard/navigation'

import { getPageSession } from '@/lib/auth/page-session'
import { SIGN_IN_PATH } from '@/lib/auth/sign-in'
import { getConfig } from '@/lib/config'
import type { Feature } from '@/lib/features'

/** Pages that exist only to make something of one feature. */
const FEATURE_PAGES: Partial<Record<DashboardPage, Feature>> = {
  '/dashboard/paste': 'pastes',
}

/**
 * The session for a dashboard page whose permissions the navigation lists.
 * Signed-out visitors go to sign-in, and people whose roles don't allow the
 * page go to Profile, which every account has.
 */
export async function requireDashboardPage(href: DashboardPage) {
  const session = await getPageSession()
  if (!session?.user) redirect(SIGN_IN_PATH)
  if (!canOpen(session.user, href)) redirect(PROFILE_ITEM.href)
  // A page that only makes something of a feature the instance turned off
  // is closed too. Settings are read only once the roles allow the page.
  const feature = FEATURE_PAGES[href]
  if (feature && !(await getConfig()).settings.general.features[feature])
    redirect(PROFILE_ITEM.href)
  return session
}
