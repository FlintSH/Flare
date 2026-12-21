const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

/** Escape arbitrary text for safe interpolation into HTML text nodes and attribute values. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char])
}

/** Alias of {@link escapeHtml} for HTML attribute values. */
export function escapeAttr(value: string): string {
  return escapeHtml(value)
}

const JSON_SCRIPT_ESCAPES: Record<string, string> = {
  '<': '\\u003c',
  '>': '\\u003e',
  '&': '\\u0026',
  '\u2028': '\\u2028',
  '\u2029': '\\u2029',
}

/**
 * Serialize a value as JSON safe for embedding inside a `<script>` tag.
 * Escapes `<`, `>`, `&`, U+2028, and U+2029 so embedded strings can never
 * close the script element or inject HTML/JS.
 */
export function serializeJsonForScript(value: unknown): string {
  const json = JSON.stringify(value)
  if (json === undefined) return 'null'
  return json.replace(/[<>&\u2028\u2029]/g, (char) => JSON_SCRIPT_ESCAPES[char])
}

/**
 * Prevent raw CSS from prematurely closing a `<style>` element.
 */
export function escapeStyleContent(css: string): string {
  return css.replace(/<\/style/gi, '<\\/style')
}
