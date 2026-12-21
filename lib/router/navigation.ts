'use client'

import { useContext } from 'react'

import {
  type AppRouterInstance,
  LinkStatusContext,
  type NavigateOptions,
  useRouterContext,
} from './context'

export type { AppRouterInstance, NavigateOptions }

export function useRouter(): AppRouterInstance {
  return useRouterContext().router
}

export function usePathname(): string {
  return useRouterContext().pathname
}

export function useSearchParams(): URLSearchParams {
  return useRouterContext().searchParams
}

export function useLinkStatus(): { pending: boolean } {
  return useContext(LinkStatusContext)
}
