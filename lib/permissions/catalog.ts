/** Shared by API authorization, navigation, and the role editor. No server imports. */
const p = <const K extends string>(
  key: K,
  label: string,
  description: string
) => ({ key, label, description })

const group = <
  const Id extends string,
  const P extends readonly {
    key: string
    label: string
    description: string
  }[],
>(
  id: Id,
  label: string,
  description: string,
  permissions: P
) => ({ id, label, description, permissions })

export const PERMISSION_GROUPS = [
  group(
    'files',
    'Files and sharing',
    'Work with your own uploads, pastes, folders, and tags.',
    [
      p('files.read', 'View files', 'Browse and download your own files.'),
      p(
        'files.upload',
        'Upload files',
        'Upload files through the dashboard and integrations.'
      ),
      p('files.update', 'Edit files', 'Organize files and set expirations.'),
      p('files.delete', 'Delete files', 'Permanently delete your own files.'),
      p(
        'files.share',
        'Share files',
        'Set visibility, password protection and link previews.'
      ),
      p(
        'pastes.create',
        'Create pastes',
        'Save text and code. Also requires Upload files.'
      ),
      p(
        'folders.manage',
        'Manage folders',
        'Create, organize, and delete your own folders.'
      ),
      p(
        'folders.share',
        'Share folders',
        'Create and revoke public folder links.'
      ),
      p(
        'tags.manage',
        'Manage tags',
        'Create tags and rules to organize your files.'
      ),
    ]
  ),
  group('links', 'Shortened links', 'Manage your own shortened URLs.', [
    p(
      'links.read',
      'View links',
      'Browse your own shortened URLs and click counts.'
    ),
    p(
      'links.create',
      'Create links',
      'Create shortened URLs. Changing a destination also requires Delete links.'
    ),
    p(
      'links.delete',
      'Delete links',
      'Permanently delete your shortened URLs. Changing a destination also requires Create links.'
    ),
  ]),
  group('account', 'Account and integrations', 'Personal settings and tools.', [
    p(
      'profile.update',
      'Edit profile',
      'Change your profile, avatar, and default upload settings.'
    ),
    p(
      'profile.export',
      'Export account',
      'Export your account and content; also requires View files and View shortened links.'
    ),
    p(
      'uploadProfiles.manage',
      'Manage upload profiles',
      'Create and edit reusable upload presets.'
    ),
    p(
      'tokens.manage',
      'Manage API tokens',
      'Create and revoke named API tokens, sign agents in to your account, and rotate your legacy upload token. Tokens and agents never exceed your current role permissions.'
    ),
    p(
      'webhooks.manage',
      'Manage webhooks',
      'Create, edit, test, and delete your own webhook endpoints.'
    ),
    p(
      'appearance.personal',
      'Personal appearance',
      'Customize your own dashboard appearance.'
    ),
  ]),
  group('invites', 'Invitations', 'Invite people to join Flare.', [
    p(
      'invites.create',
      'Create invites',
      'Create invite links and revoke your own. People can join with a link even while registration is closed.'
    ),
    p(
      'invites.manage',
      'Manage all invites',
      'View and revoke invite links created by anyone, including who joined with them.'
    ),
  ]),
  group(
    'users',
    'User management',
    'Manage accounts below your highest role.',
    [
      p('users.read', 'View users', 'Browse accounts and their usage.'),
      p(
        'users.create',
        'Create users',
        'Create accounts even when public registration is closed.'
      ),
      p(
        'users.update',
        'Edit users',
        'Change account identity, password, avatar, and URL identifiers.'
      ),
      p(
        'users.delete',
        'Delete users',
        'Permanently delete accounts and their content.'
      ),
      p(
        'users.sessions',
        'Revoke sessions',
        'Sign another account out of its browser sessions.'
      ),
      p(
        'users.email',
        'Manage email access',
        'Exempt accounts from email verification or resend verification.'
      ),
      p(
        'users.roles',
        'Assign roles',
        'Assign or remove lower roles with permissions you already hold.'
      ),
    ]
  ),
  group(
    'moderation',
    'Content moderation',
    'Instance-wide access to other accounts’ content.',
    [
      p(
        'content.read',
        'View all content',
        'Inspect other users’ files and links, including private and password-protected files.'
      ),
      p(
        'content.update',
        'Edit all content',
        'Change other users’ file visibility and content settings.'
      ),
      p(
        'content.delete',
        'Delete all content',
        'Permanently delete other users’ files and shortened URLs.'
      ),
    ]
  ),
  group(
    'instance',
    'Instance management',
    'Manage settings and access to Flare.',
    [
      p(
        'audit.read',
        'View audit log',
        'Inspect instance-wide activity, historical account names, filenames, and security events, including private content metadata.'
      ),
      p(
        'roles.manage',
        'Manage roles',
        'Create and edit lower roles with permissions you already hold.'
      ),
      p('settings.read', 'View settings', 'View instance configuration.'),
      p(
        'settings.general',
        'General settings',
        'Change instance details and general behavior.'
      ),
      p(
        'settings.security',
        'Security settings',
        'Change registration, sign-in, and access policies.'
      ),
      p(
        'settings.storage',
        'Storage settings',
        'Change storage, upload limits, and file processing.'
      ),
      p(
        'settings.email',
        'Email settings',
        'Configure outgoing mail, recovery, and email verification.'
      ),
      p(
        'appearance.manage',
        'Instance appearance',
        'Change published branding and appearance policies.'
      ),
      p(
        'quotas.bypass',
        'Bypass storage quota',
        'Exempt your account from the storage quota. Maximum file size still applies.'
      ),
      p(
        'administrator',
        'Administrator',
        'Grant every permission, including future permissions, and bypass the role hierarchy. Assign only to trusted instance administrators.'
      ),
    ]
  ),
] as const

export type Permission =
  (typeof PERMISSION_GROUPS)[number]['permissions'][number]['key']
const permissionKeys = (
  groups: readonly { permissions: readonly { key: Permission }[] }[]
): Permission[] =>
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
