import type { User } from '@/hooks/use-user-management'

/** An account as the people search lists it. */
export type Person = Pick<User, 'id' | 'name' | 'email' | 'image' | 'roles'>

/** The query key name of every people search, to read them again after a change. */
export const PEOPLE_SEARCH = 'people-search'

/** The letters an avatar shows when the account has no picture. */
export function initials(name: string | null | undefined) {
  return (name ?? '')
    .split(' ')
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()
}
