/** Shared by API authorization, navigation, and the role editor. No server imports. */
const CATALOG = [
  [
    'files|Files and sharing|Work with your own uploads, pastes, folders, and tags.',
    'files.read|View files|Browse and download your own files.',
    'files.upload|Upload files|Upload files through the dashboard and integrations.',
    'files.update|Edit files|Organize files and set expirations.',
    'files.delete|Delete files|Permanently delete your own files.',
    'files.share|Share files|Set visibility, password protection and link previews.',
    'pastes.create|Create pastes|Save text and code. Also requires Upload files.',
    'folders.manage|Manage folders|Create, organize, and delete your own folders.',
    'folders.share|Share folders|Create and revoke public folder links.',
    'tags.manage|Manage tags|Create tags and rules to organize your files.',
  ],
  [
    'links|Shortened links|Manage your own shortened URLs.',
    'links.read|View links|Browse your own shortened URLs and click counts.',
    'links.create|Create links|Create shortened URLs. Changing a destination also requires Delete links.',
    'links.delete|Delete links|Permanently delete your shortened URLs. Changing a destination also requires Create links.',
  ],
  [
    'account|Account and integrations|Personal settings and tools.',
    'profile.update|Edit profile|Change your profile, avatar, and default upload settings.',
    'profile.export|Export account|Export your account and content; also requires View files and View shortened links.',
    'uploadProfiles.manage|Manage upload profiles|Create and edit reusable upload presets.',
    'tokens.manage|Manage API tokens|Create and revoke named API tokens, sign agents in to your account, and rotate your legacy upload token. Tokens and agents never exceed your current role permissions.',
    'webhooks.manage|Manage webhooks|Create, edit, test, and delete your own webhook endpoints.',
    'appearance.personal|Personal appearance|Customize your own dashboard appearance.',
  ],
  [
    'invites|Invitations|Invite people to join Flare.',
    'invites.create|Create invites|Create invite links and revoke your own. People can join with a link even while registration is closed.',
    'invites.manage|Manage all invites|View and revoke invite links created by anyone, including who joined with them.',
  ],
  [
    'users|User management|Manage accounts below your highest role.',
    'users.read|View users|Browse accounts and their usage.',
    'users.create|Create users|Create accounts even when public registration is closed.',
    'users.update|Edit users|Change account identity, password, avatar, and URL identifiers.',
    'users.delete|Delete users|Permanently delete accounts and their content.',
    'users.sessions|Revoke sessions|Sign another account out of its browser sessions.',
    'users.email|Manage email access|Exempt accounts from email verification or resend verification.',
    'users.roles|Assign roles|Assign or remove lower roles with permissions you already hold.',
  ],
  [
    'moderation|Content moderation|Instance-wide access to other accounts’ content.',
    'content.read|View all content|Inspect other users’ files and links, including private and password-protected files.',
    'content.update|Edit all content|Change other users’ file visibility and content settings.',
    'content.delete|Delete all content|Permanently delete other users’ files and shortened URLs.',
  ],
  [
    'instance|Instance management|Manage settings and access to Flare.',
    'audit.read|View audit log|Inspect instance-wide activity, historical account names, filenames, and security events, including private content metadata.',
    'roles.manage|Manage roles|Create and edit lower roles with permissions you already hold.',
    'settings.read|View settings|View instance configuration.',
    'settings.general|General settings|Change instance details and general behavior.',
    'settings.security|Security settings|Change registration, sign-in, and access policies.',
    'settings.storage|Storage settings|Change storage, upload limits, and file processing.',
    'settings.email|Email settings|Configure outgoing mail, recovery, and email verification.',
    'appearance.manage|Instance appearance|Change published branding and appearance policies.',
    'quotas.bypass|Bypass storage quota|Exempt your account from the storage quota. Maximum file size still applies.',
    'administrator|Administrator|Grant every permission, including future permissions, and bypass the role hierarchy. Assign only to trusted instance administrators.',
  ],
] as const

type GroupItem<T extends readonly string[]> = T extends readonly [
  string,
  ...infer R extends readonly string[],
]
  ? R[number]
  : never
type KeyOf<S extends string> = S extends `${infer K}|${string}` ? K : never
export type Permission = KeyOf<GroupItem<(typeof CATALOG)[number]>>

export const PERMISSION_GROUPS = CATALOG.map(([head, ...items]) => {
  const [id, label, description] = head.split('|')
  return {
    id,
    label,
    description,
    permissions: items.map((item) => {
      const [key, label, description] = item.split('|')
      return { key: key as Permission, label, description }
    }),
  }
})

const permissionKeys = (groups: typeof PERMISSION_GROUPS): Permission[] =>
  groups.flatMap((entry) => entry.permissions.map((perm) => perm.key))
export const ALL_PERMISSIONS: readonly Permission[] =
  permissionKeys(PERMISSION_GROUPS)
export const DEFAULT_PERMISSIONS: readonly Permission[] = permissionKeys(
  PERMISSION_GROUPS.filter((entry) =>
    ['files', 'links', 'account'].includes(entry.id)
  )
)

export interface RoleSummary {
  id: string
  name: string
  description: string
  color: string
  position: number
  systemKey: string | null
  permissions: string[]
}
export interface PermissionSubject {
  permissions?: readonly string[]
}

export function hasPermission(
  subject: PermissionSubject | null | undefined,
  permission: Permission
): boolean {
  return Boolean(
    subject?.permissions?.includes('administrator') ||
    subject?.permissions?.includes(permission)
  )
}

/** What a settings page may name: accounts, and the files in them. */
export function namesVisibleTo(user: PermissionSubject) {
  return {
    accounts: hasPermission(user, 'users.read'),
    files: hasPermission(user, 'content.read'),
  }
}

/** Unknown stored permission keys fail closed; administrator includes future catalog additions. */
export function resolvePermissions(
  roles: readonly Pick<RoleSummary, 'permissions'>[]
): Permission[] {
  const granted = new Set(roles.flatMap((role) => role.permissions))
  return ALL_PERMISSIONS.filter(
    (permission) => granted.has('administrator') || granted.has(permission)
  )
}
