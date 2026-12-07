'use client'

import { Fragment, type ReactNode } from 'react'

import Link from 'next/link'

import {
  CARD_MENU,
  FILE_ACTIONS,
  type FileActionId,
} from '@/components/dashboard/file-card/actions'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu'

import type { FileActionHandler } from './use-file-actions'

/**
 * A file's quick actions as menu items, in the card menu's groups. `extra`,
 * such as plugin actions, is a group of its own just above Delete.
 */
export function FileActionMenuItems({
  offered,
  label,
  groups = CARD_MENU,
  extra,
}: {
  offered: (id: FileActionId) => FileActionHandler | undefined
  label: (id: FileActionId) => string
  groups?: readonly (readonly FileActionId[])[]
  extra?: ReactNode
}) {
  const shown: Array<readonly FileActionId[] | 'extra'> = groups
    .map((group) => group.filter((id) => offered(id)))
    .filter((group) => group.length)
  if (extra) {
    const at = shown.findIndex(
      (group) => group !== 'extra' && group.includes('delete')
    )
    shown.splice(at === -1 ? shown.length : at, 0, 'extra')
  }
  return shown.map((group, index) => (
    <Fragment key={group === 'extra' ? 'extra' : group.join()}>
      {index > 0 && <DropdownMenuSeparator />}
      {group === 'extra'
        ? extra
        : group.map((id) => {
            const handler = offered(id)
            if (!handler) return null
            const { icon: Icon } = FILE_ACTIONS[id]
            const content = (
              <>
                <Icon />
                {label(id)}
              </>
            )
            return (
              <DropdownMenuItem
                key={id}
                asChild={!!handler.href}
                disabled={handler.disabled}
                onSelect={handler.run}
                className={
                  id === 'delete'
                    ? 'text-destructive focus:bg-danger/10 focus:text-destructive'
                    : undefined
                }
              >
                {!handler.href ? (
                  content
                ) : handler.download ? (
                  <a href={handler.href} download={handler.download}>
                    {content}
                  </a>
                ) : (
                  <Link prefetch={false} href={handler.href}>
                    {content}
                  </Link>
                )}
              </DropdownMenuItem>
            )
          })}
    </Fragment>
  ))
}
