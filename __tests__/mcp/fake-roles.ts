export type FakeRole = {
  id: string
  name: string
  systemKey: string | null
  position: number
  permissions: string[]
}

export type FakeUser = {
  id: string
  name: string
  email: string
  roleIds: string[]
}

/** A database over these rows; the real role and access helpers run on it. */
export function fakeDatabase(
  state: () => { roles: FakeRole[]; users?: FakeUser[] }
) {
  const view = () => ({ users: [], ...state() })
  const full = (role: FakeRole) => ({
    description: '',
    color: '#64748b',
    ...role,
  })
  const roleOf = (id: string) => view().roles.find((role) => role.id === id)!
  return {
    role: {
      findMany: async (query?: { where?: { id?: { in: string[] } } }) =>
        view()
          .roles.filter(
            (role) => !query?.where?.id || query.where.id.in.includes(role.id)
          )
          .map(full),
      findUnique: async ({
        where,
      }: {
        where: { id?: string; systemKey?: string }
      }) => {
        const role = view().roles.find((candidate) =>
          where.systemKey
            ? candidate.systemKey === where.systemKey
            : candidate.id === where.id
        )
        return role ? full(role) : null
      },
    },
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const user = view().users.find((candidate) => candidate.id === where.id)
        return user
          ? { ...user, roles: user.roleIds.map((id) => full(roleOf(id))) }
          : null
      },
      findMany: async ({
        where,
      }: {
        where: Record<string, { equals?: string; in?: string[] }>
      }) => {
        if (where.id?.in)
          return view()
            .users.filter((user) => where.id.in!.includes(user.id))
            .map((user) => ({
              ...user,
              emailVerified: null,
              emailExempt: false,
              pendingEmail: null,
              createdAt: new Date(),
            }))
        const [field, { equals }] = Object.entries(where)[0] as [
          'name' | 'email',
          { equals: string },
        ]
        return view().users.filter(
          (user) => user[field].toLowerCase() === equals.toLowerCase()
        )
      },
    },
  }
}

export const EVERYONE: FakeRole = {
  id: 'role-everyone',
  name: 'Everyone',
  systemKey: 'everyone',
  position: 0,
  permissions: ['files.read'],
}
export const MEMBERS: FakeRole = {
  id: 'role-members',
  name: 'Members',
  systemKey: null,
  position: 10,
  permissions: ['files.upload'],
}
export const MAIL: FakeRole = {
  id: 'role-mail',
  name: 'Mail',
  systemKey: null,
  position: 20,
  permissions: ['settings.email'],
}
export const everyoneWith = (...permissions: string[]): FakeRole => ({
  ...EVERYONE,
  permissions: [...EVERYONE.permissions, ...permissions],
})
