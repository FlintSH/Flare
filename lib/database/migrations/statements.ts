/** One statement of an SQL script. */
export interface Statement {
  /** The statement as written, without the semicolon that ends it. */
  text: string
  /** The line of the script it starts on, counted from 1. */
  line: number
  /** Its first words in lower case, five at most. They tell its kind. */
  words: string[]
}

// PostgreSQL's own idea of these: every character outside ASCII can be part
// of a name, so a non-breaking space is no space.
const SPACE = /[ \t\n\r\f\v]+/y
const NAME = /[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*/y
const DOLLAR_QUOTE = /\$(?:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/y

const HEAD_WORDS = 5
/** The statements whose body can be written as BEGIN ATOMIC ... END. */
const CREATES_ROUTINE = /^create (or replace )?(function|procedure)\b/

function matchAt(pattern: RegExp, script: string, at: number): string | null {
  pattern.lastIndex = at
  return pattern.exec(script)?.[0] ?? null
}

/** Where the text after the next `closing` starts, or the end of the script. */
function after(script: string, closing: string, from: number): number {
  const at = script.indexOf(closing, from)
  return at < 0 ? script.length : at + closing.length
}

function afterLineComment(script: string, from: number): number {
  let at = from
  while (at < script.length && script[at] !== '\n' && script[at] !== '\r') at++
  return at
}

/** Block comments nest, unlike in C. */
function afterBlockComment(script: string, from: number): number {
  const delimiter = /\/\*|\*\//g
  delimiter.lastIndex = from
  let depth = 0
  for (const { 0: found, index } of script.matchAll(delimiter)) {
    depth += found === '/*' ? 1 : -1
    if (depth === 0) return index + found.length
  }
  return script.length
}

/**
 * Reads the rest of an `E'...'` string, where a backslash takes the next
 * character with it. A string that starts on a later line, with nothing but
 * space and comments between, continues the one before and its rules.
 */
function afterEscapedString(script: string, from: number): number {
  let at = from
  while (at < script.length) {
    if (script[at] === '\\') {
      at += 2
    } else if (script[at] !== "'") {
      at++
    } else if (script[at + 1] === "'") {
      at += 2
    } else {
      const end = at + 1
      let next = end
      for (;;) {
        const space = matchAt(SPACE, script, next)
        if (space) next += space.length
        else if (script.startsWith('--', next))
          next = afterLineComment(script, next)
        else break
      }
      const continues =
        script[next] === "'" && /[\n\r]/.test(script.slice(end, next))
      if (!continues) return end
      at = next + 1
    }
  }
  return script.length
}

/**
 * Splits an SQL script at the semicolons that end its statements, leaving
 * alone those inside quotes, comments, dollar quotes, parentheses (the
 * commands of a rule) and `BEGIN ATOMIC` bodies, as psql does. Statements that
 * are empty or only comments are left out. An unfinished quote or comment runs
 * to the end of the script, and PostgreSQL then reports it.
 *
 * It reads strings the way PostgreSQL does with `standard_conforming_strings`
 * on, the default since version 9.1.
 */
export function splitStatements(script: string): Statement[] {
  const statements: Statement[] = []
  let at = 0
  let line = 1
  let countedTo = 0
  let start = -1
  let words: string[] = []
  let previousWord = ''
  let parentheses = 0
  let blocks = 0

  const finish = (end: number) => {
    if (start >= 0) {
      for (let i = countedTo; i < start; i++) if (script[i] === '\n') line++
      countedTo = start
      statements.push({
        text: script.slice(start, end).replace(/[ \t\n\r\f\v]+$/, ''),
        line,
        words,
      })
    }
    start = -1
    words = []
    previousWord = ''
    parentheses = 0
    blocks = 0
  }

  while (at < script.length) {
    const space = matchAt(SPACE, script, at)
    if (space) {
      at += space.length
      continue
    }
    if (script.startsWith('--', at)) {
      at = afterLineComment(script, at)
      continue
    }
    if (script.startsWith('/*', at)) {
      at = afterBlockComment(script, at)
      continue
    }
    const character = script[at]
    if (character === ';' && parentheses === 0 && blocks === 0) {
      finish(at)
      at++
      continue
    }

    if (start < 0) start = at
    const name = matchAt(NAME, script, at)
    if (name) {
      at += name.length
      const word = name.toLowerCase()
      if (word === 'e' && script[at] === "'") {
        at = afterEscapedString(script, at + 1)
        continue
      }
      if (words.length < HEAD_WORDS) words.push(word)
      if (parentheses === 0) {
        // CASE ends with END too, so it counts once a body is open.
        if (blocks > 0 && word === 'case') blocks++
        else if (blocks > 0 && word === 'end') blocks--
        else if (
          blocks === 0 &&
          word === 'atomic' &&
          previousWord === 'begin' &&
          CREATES_ROUTINE.test(words.join(' '))
        )
          blocks = 1
      }
      previousWord = word
      continue
    }

    const tag = character === '$' ? matchAt(DOLLAR_QUOTE, script, at) : null
    if (tag) {
      at = after(script, tag, at + tag.length)
    } else if (character === "'" || character === '"') {
      // A doubled quote inside reads as two strings side by side, which ends
      // in the same place.
      at = after(script, character, at + 1)
    } else {
      if (character === '(') parentheses++
      else if (character === ')' && parentheses > 0) parentheses--
      at++
    }
  }
  finish(script.length)
  return statements
}

/** Whether a statement opens a transaction, as `BEGIN` does. */
export function startsTransaction({ words }: Statement): boolean {
  return /^(begin|start transaction)\b/.test(words.join(' '))
}

/**
 * Whether a statement ends the transaction around it. `ROLLBACK TO` keeps it
 * open, `AND CHAIN` opens the next one, and `COMMIT PREPARED` is about another.
 */
export function endsTransaction({ words }: Statement): boolean {
  return /^(commit|end|rollback|abort)( work| transaction)?( and no chain)?$/.test(
    words.join(' ')
  )
}
