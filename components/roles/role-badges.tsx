import { Badge } from '@/components/ui/badge'

import type { RoleSummary } from '@/lib/permissions/catalog'

export type RoleChip = Pick<RoleSummary, 'id' | 'name' | 'color'>

export function RoleDot({ color }: { color: string }) {
  return (
    <span
      className="h-2 w-2 shrink-0 rounded-full"
      style={{ backgroundColor: color }}
      aria-hidden="true"
    />
  )
}

export function RoleBadges({ roles }: { roles: RoleChip[] }) {
  return (
    <span className="flex flex-wrap gap-1.5">
      {roles.length ? (
        roles.map((role) => (
          <Badge
            key={role.id}
            variant="outline"
            className="gap-1.5 bg-muted/30 text-foreground"
          >
            <RoleDot color={role.color} />
            <span className="truncate">{role.name}</span>
          </Badge>
        ))
      ) : (
        <span className="text-xs text-muted-foreground">Everyone</span>
      )}
    </span>
  )
}
