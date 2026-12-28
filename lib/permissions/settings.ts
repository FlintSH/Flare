import {
  type Permission,
  type PermissionSubject,
  hasPermission,
} from './catalog'

type PermissionTree = { [key: string]: Permission | PermissionTree }

/**
 * The MCP server's fields each have their own permission: turning it on opens
 * an endpoint agents authenticate to, the same class of change as
 * registration and OIDC. Letting agents administer the instance is for an
 * administrator alone.
 */
const SETTINGS_PERMISSIONS: PermissionTree = {
  appearance: 'appearance.manage',
  advanced: 'administrator',
  general: {
    storage: 'settings.storage',
    oidc: 'settings.security',
    registrations: 'settings.security',
    credits: 'settings.general',
    ocr: 'settings.general',
    visualSearch: 'settings.general',
    mcp: {
      enabled: 'settings.security',
      administration: 'administrator',
    },
  },
}
/** Who may see and change custom CSS and head HTML, the `advanced` section. */
export const CUSTOM_STYLES_PERMISSION =
  SETTINGS_PERMISSIONS.advanced as Permission

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

function nodeAllowed(
  subject: PermissionSubject,
  node: PermissionTree,
  value: unknown,
  leavesNeedObject = false
): boolean {
  if (!isRecord(value)) return false
  const entries = Object.entries(value)
  return (
    entries.length > 0 &&
    entries.every(([key, child]) => {
      if (!Object.hasOwn(node, key)) return false
      const rule = node[key]
      return typeof rule === 'string'
        ? (!leavesNeedObject || isRecord(child)) && hasPermission(subject, rule)
        : nodeAllowed(subject, rule, child)
    })
  )
}

export function settingsPatchAllowed(
  subject: PermissionSubject,
  settings: Record<string, unknown>
): boolean {
  return nodeAllowed(subject, SETTINGS_PERMISSIONS, settings, true)
}

/**
 * The permission one settings field needs, as `settingsPatchAllowed` decides
 * it, by its dotted path: `general.storage`, `general.mcp.enabled`,
 * `appearance.theme`. Fields of `general` and `general.mcp` have their own;
 * any other section has one for all of it. Undefined for a field nobody may
 * change through a settings patch.
 */
export function settingsFieldPermission(path: string): Permission | undefined {
  let node: Permission | PermissionTree = SETTINGS_PERMISSIONS
  for (const part of path.split('.')) {
    if (typeof node === 'string') return node
    if (!Object.hasOwn(node, part)) return undefined
    node = node[part]
  }
  return typeof node === 'string' ? node : undefined
}
