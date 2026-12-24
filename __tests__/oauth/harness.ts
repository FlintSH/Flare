import { beforeEach } from 'vitest'

import { type AuditInput, configureAuditWriter } from '@/lib/audit'
import { DEFAULT_CONFIG } from '@/lib/config'

/** What the audit log receives, emptied before each test. */
export function auditEvents(): Partial<AuditInput>[] {
  const events: Partial<AuditInput>[] = []
  beforeEach(() => {
    events.length = 0
    configureAuditWriter(async (event) => {
      events.push(event as Partial<AuditInput>)
    })
  })
  return events
}

/** The default settings with the MCP server on or off. */
export function mcpConfig(enabled = true) {
  const config = structuredClone(DEFAULT_CONFIG)
  config.settings.general.mcp.enabled = enabled
  return config
}
