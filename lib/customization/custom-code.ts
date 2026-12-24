/**
 * An administrator's custom CSS and head HTML, as every page receives them.
 * Browser-safe.
 */

// Rules whose blocks hold rules, so their style rules are rewritten too.
// Any other at-rule, such as @font-face or @keyframes, holds descriptors or
// keyframes, where `!important` is invalid or ignored: it is kept as written.
const GROUP_RULES = new Set([
  'container',
  'document',
  '-moz-document',
  'layer',
  'media',
  'scope',
  'starting-style',
  'supports',
])
// Deeper nesting than any real stylesheet is kept as written.
const MAX_DEPTH = 32
const OPENERS: Record<string, string> = { '(': ')', '[': ']', '{': '}' }
const AT_RULE = /@([\w-]+)/y

function isSpace(char: string | undefined) {
  return (
    char === ' ' ||
    char === '\t' ||
    char === '\n' ||
    char === '\r' ||
    char === '\f'
  )
}

function isComment(css: string, i: number) {
  return css[i] === '/' && css[i + 1] === '*'
}

/** Where an unquoted `url(` that starts at `i` ends, or -1 for any other `(`. */
function unquotedUrlEnd(css: string, i: number) {
  if (!/(?:^|[^\w-])url$/i.test(css.slice(Math.max(0, i - 4), i))) return -1
  let j = i + 1
  while (isSpace(css[j])) j++
  if (css[j] === '"' || css[j] === "'") return -1
  for (; j < css.length; j++) {
    if (css[j] === '\\') j++
    else if (css[j] === ')') return j + 1
  }
  return css.length
}

/**
 * Where the token or bracketed group that starts at `i` ends: a comment, a
 * string, an escape, a `url()`, or a `()`, `[]` or `{}` group with everything
 * inside it. `closed` is false when the input ends first.
 */
function scan(css: string, i: number): { end: number; closed: boolean } {
  const closers: string[] = []
  do {
    const char = css[i]
    const urlEnd = char === '(' ? unquotedUrlEnd(css, i) : -1
    if (isComment(css, i)) {
      const end = css.indexOf('*/', i + 2)
      i = end === -1 ? css.length : end + 2
    } else if (char === '"' || char === "'") {
      let j = i + 1
      // An unescaped line break ends a string, as it does for the browser.
      while (j < css.length && css[j] !== char && css[j] !== '\n')
        j += css[j] === '\\' ? 2 : 1
      i = css[j] === char ? j + 1 : j
    } else if (char === '\\') {
      i += 2
    } else if (urlEnd !== -1) {
      i = urlEnd
    } else if (OPENERS[char]) {
      closers.push(OPENERS[char])
      i++
    } else {
      if (char === closers.at(-1)) closers.pop()
      i++
    }
  } while (closers.length > 0 && i < css.length)
  return { end: Math.min(i, css.length), closed: closers.length === 0 }
}

function significant(css: string, i: number, end: number) {
  while (i < end && (isSpace(css[i]) || isComment(css, i)))
    i = isComment(css, i) ? scan(css, i).end : i + 1
  return i
}

function important(declaration: string) {
  let valueEnd = 0
  let colon = false
  for (let i = 0; i < declaration.length;) {
    const { end } = scan(declaration, i)
    if (!isSpace(declaration[i]) && !isComment(declaration, i)) {
      colon ||= declaration[i] === ':'
      valueEnd = end
    }
    i = end
  }
  const value = declaration.slice(0, valueEnd)
  if (!colon || /!\s*important$/i.test(value)) return declaration
  return `${value} !important${declaration.slice(valueEnd)}`
}

/**
 * Rewrites the items between `start` and `end`: style rules and at-rules, or
 * with `declarations`, the contents of a style rule.
 */
function rewrite(
  css: string,
  start: number,
  end: number,
  declarations: boolean,
  depth: number
): string {
  let out = ''
  let i = start
  while (i < end) {
    const first = significant(css, i, end)
    let j = first
    while (j < end && css[j] !== ';' && css[j] !== '{') j = scan(css, j).end
    const head = css.slice(i, Math.min(j, end))
    AT_RULE.lastIndex = first
    const atRule = AT_RULE.exec(css)?.[1]
    // A custom property may hold a `{}` block; it is still a declaration.
    const customProperty = declarations && /^--[^:]*:/.test(css.slice(first, j))
    if (j < end && css[j] === '{' && !customProperty) {
      const block = scan(css, j)
      const inner = block.closed ? block.end - 1 : block.end
      const nested =
        atRule === undefined || GROUP_RULES.has(atRule.toLowerCase())
      out +=
        nested && depth < MAX_DEPTH
          ? `${head}{${rewrite(css, j + 1, inner, declarations || atRule === undefined, depth + 1)}${block.closed ? '}' : ''}`
          : css.slice(i, block.end)
      i = block.end
      continue
    }
    if (customProperty) while (j < end && css[j] !== ';') j = scan(css, j).end
    const item = css.slice(i, Math.min(j, end))
    out += declarations && atRule === undefined ? important(item) : item
    if (j < end) out += ';'
    i = j + 1
  }
  return out
}

/**
 * Custom CSS as pages receive it. Every declaration of its style rules,
 * including those inside @media, @supports, @container and @layer blocks, is
 * made `!important`, so it wins over Flare's own styles whatever their
 * specificity. Everything else arrives as written: strings, comments,
 * `url()` values, @import and @font-face rules, and keyframes.
 */
export function customStylesheet(css: string): string {
  return rewrite(css, 0, css.length, false, 0)
}

const VOID_TAGS = new Set(['base', 'link', 'meta'])
// Head elements taken whole, up to their end tag.
const CONTENT_TAGS = new Set([
  'noscript',
  'script',
  'style',
  'template',
  'title',
])
// Left out whole: what these hold isn't the page's own, such as a script in
// an SVG or an iframe.
const FOREIGN_TAGS = new Set([
  'iframe',
  'math',
  'noembed',
  'noframes',
  'svg',
  'textarea',
  'xmp',
])

/** Where the tag whose name ends at `i` ends, or -1 without a closing quote or `>`. */
function tagEnd(html: string, i: number) {
  while (i < html.length) {
    while (isSpace(html[i]) || html[i] === '/') i++
    if (html[i] === '>') return i + 1
    i++
    while (i < html.length && !/[\s/>=]/.test(html[i])) i++
    while (isSpace(html[i])) i++
    if (html[i] !== '=') continue
    i++
    while (isSpace(html[i])) i++
    const quote = html[i]
    if (quote === '"' || quote === "'") {
      const close = html.indexOf(quote, i + 1)
      if (close === -1) return -1
      i = close + 1
    } else {
      while (i < html.length && !/[\s>]/.test(html[i])) i++
    }
  }
  return -1
}

/**
 * The head elements in custom head HTML, in order and as written: base, link,
 * meta, noscript, script, style, template and title. Anything else, such as
 * text or a `div`, would end the head, so it is left out; head elements inside
 * it are kept. A tag that never ends would take the page with it, so it is
 * left out too.
 */
export function customHeadHtml(html: string): string {
  let out = ''
  let i = 0
  while (i < html.length) {
    const open = html.indexOf('<', i)
    if (open === -1) break
    if (html.startsWith('<!--', open)) {
      const end = html.indexOf('-->', open + 4)
      i = end === -1 ? html.length : end + 3
      continue
    }
    const tag = /^<([a-z][^\s/>]*)/i.exec(html.slice(open, open + 100))
    if (!tag) {
      const end = /[/!?]/.test(html[open + 1] ?? '')
        ? html.indexOf('>', open)
        : open
      i = end === -1 ? html.length : end + 1
      continue
    }
    const name = tag[1].toLowerCase()
    if (name === 'plaintext') break
    i = tagEnd(html, open + tag[0].length)
    if (i === -1) break
    if (VOID_TAGS.has(name)) out += html.slice(open, i)
    if (!CONTENT_TAGS.has(name) && !FOREIGN_TAGS.has(name)) continue
    const endTag = new RegExp(`</${name}(?=[\\s/>]|$)`, 'gi')
    endTag.lastIndex = i
    const close = endTag.exec(html)?.index ?? html.length
    if (CONTENT_TAGS.has(name)) out += `${html.slice(open, close)}</${name}>`
    i = html.indexOf('>', close) + 1 || html.length
  }
  return out
}
