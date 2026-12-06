'use client'

import { createContext, useContext } from 'react'

import type { Permission } from '@/lib/permissions/catalog'

const SwitchedOffContext = createContext<readonly Permission[]>([])

/**
 * The permissions whose feature this instance turned off, for the pages
 * inside it to treat as missing. Only what the browser shows changes; the
 * server refuses at the write itself.
 */
export function SwitchedOffProvider({
  permissions,
  children,
}: {
  permissions: readonly Permission[]
  children: React.ReactNode
}) {
  return (
    <SwitchedOffContext.Provider value={permissions}>
      {children}
    </SwitchedOffContext.Provider>
  )
}

export const useSwitchedOff = () => useContext(SwitchedOffContext)
