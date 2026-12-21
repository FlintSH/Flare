'use client'

import { useEffect } from 'react'

import { UserList } from '@/components/dashboard/user-list'
import { InviteManager } from '@/components/invites/invite-manager'
import { pagePanelClassName } from '@/components/layout/page-header'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

import { useSearchParams } from '@/lib/router/navigation'
import { cn } from '@/lib/utils'

import { NEW_INTENT_PARAM } from '@/hooks/use-new-intent'

type Tab = 'accounts' | 'invites'

/**
 * Puts a tab in the address: Accounts has no name of its own. A tab someone
 * picks also drops a `new` request nothing answered, which would hold the
 * page on its own tab.
 */
function showTab(tab: Tab, picked: boolean) {
  const url = new URL(window.location.href)
  if (tab === 'invites') url.searchParams.set('tab', 'invites')
  else url.searchParams.delete('tab')
  if (picked) url.searchParams.delete(NEW_INTENT_PARAM)
  window.history.replaceState(null, '', url.pathname + url.search)
}

export function UsersWorkspace({ showInvites }: { showInvites: boolean }) {
  const params = useSearchParams()
  // `?new=user` and `?new=invite` each open on their own tab, whichever tab
  // the address names.
  const intent = params.get(NEW_INTENT_PARAM)
  const asked =
    intent === 'invite'
      ? 'invites'
      : intent === 'user'
        ? 'accounts'
        : params.get('tab') === 'invites'
          ? 'invites'
          : 'accounts'
  const tab: Tab = showInvites ? asked : 'accounts'
  // The create dialog takes `new` out of the address once it opens; the tab
  // it opened on has to be there by then.
  useEffect(() => {
    if (intent && showInvites) showTab(tab, false)
  }, [intent, showInvites, tab])
  if (!showInvites)
    return (
      <div className={pagePanelClassName}>
        <UserList />
      </div>
    )
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => showTab(value as Tab, true)}
      className="space-y-4"
    >
      <TabsList className="grid w-full grid-cols-2 sm:inline-grid sm:w-auto">
        <TabsTrigger value="accounts">Accounts</TabsTrigger>
        <TabsTrigger value="invites">Invites</TabsTrigger>
      </TabsList>
      <TabsContent
        value="accounts"
        tabIndex={-1}
        className={cn('mt-0', pagePanelClassName)}
      >
        <UserList />
      </TabsContent>
      <TabsContent
        value="invites"
        tabIndex={-1}
        className={cn('mt-0', pagePanelClassName)}
      >
        <InviteManager context="users" />
      </TabsContent>
    </Tabs>
  )
}
