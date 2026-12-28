import { useContext } from 'react'

import {
  type AppRouterInstance,
  LinkStatusContext,
  type NavigateOptions,
  useRouterContext,
} from './context'

export type { AppRouterInstance, NavigateOptions }

export const useRouter = (): AppRouterInstance => useRouterContext().router
export const usePathname = (): string => useRouterContext().pathname
export const useSearchParams = (): URLSearchParams =>
  useRouterContext().searchParams
export const useLinkStatus = (): { pending: boolean } =>
  useContext(LinkStatusContext)
