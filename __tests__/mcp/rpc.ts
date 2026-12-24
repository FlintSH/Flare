import type { AgentPrincipal } from '@/lib/mcp/auth'
import { TOOL_CATALOG, type ToolName } from '@/lib/mcp/catalog'
import { type McpRequestExtra, mcpHandler } from '@/lib/mcp/server'

export const ERAS = ['2025-11-25', '2026-07-28'] as const
export type Era = (typeof ERAS)[number]

export type Rpc = {
  status: number
  /** A JSON-RPC answer has exactly one of these. */
  result?: {
    tools?: {
      name: string
      title?: string
      description?: string
      inputSchema?: {
        type?: string
        properties?: Record<string, unknown>
        required?: string[]
      }
      outputSchema?: { type?: string; properties?: object }
      annotations?: Record<string, unknown>
    }[]
    content?: {
      type: string
      text?: string
      data?: string
      mimeType?: string
    }[]
    structuredContent?: unknown
    isError?: boolean
    instructions?: string
    [key: string]: unknown
  }
  error?: { code: number; message: string }
  text: string
}

/**
 * One JSON-RPC request through the handler, as a client of that protocol
 * revision sends it. The 2026-07-28 revision repeats the method and tool name
 * in headers and carries the client's details in `_meta` on every request.
 * `extra` is what the route passes after authenticating: the principal and,
 * for a tool call, the catalog tool it names.
 */
export async function rpc(
  who: AgentPrincipal | null,
  era: Era,
  method: string,
  params?: Record<string, unknown>,
  extra: (who: AgentPrincipal) => McpRequestExtra = (principal) => ({
    principal,
    calling:
      method === 'tools/call' &&
      typeof params?.name === 'string' &&
      Object.hasOwn(TOOL_CATALOG, params.name)
        ? (params.name as ToolName)
        : null,
  })
): Promise<Rpc> {
  const modern = era === '2026-07-28'
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  }
  if (method !== 'initialize') headers['mcp-protocol-version'] = era
  if (modern) {
    headers['mcp-method'] = method
    if (method === 'tools/call') headers['mcp-name'] = String(params?.name)
    params = {
      ...params,
      _meta: {
        'io.modelcontextprotocol/protocolVersion': era,
        'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
        'io.modelcontextprotocol/clientCapabilities': {},
      },
    }
  }
  const response = await mcpHandler().fetch(
    new Request('https://flare.test/api/mcp', {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
    who
      ? {
          authInfo: {
            token: '',
            clientId: who.credentialKey,
            scopes: [...who.scopes],
            extra: extra(who),
          },
        }
      : undefined
  )
  const text = await response.text()
  // Older revisions may answer one message as an event stream.
  const message = JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text)
  return {
    status: response.status,
    result: message.result,
    error: message.error,
    text,
  }
}
