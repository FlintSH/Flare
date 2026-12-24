import { describe, expect, it } from 'vitest'

import {
  DEFAULT_PERSONAL_EMBED,
  EMBED_LIMITS,
  isValidPersonalEmbed,
} from '@/lib/embeds/defaults'
import { personalEmbedSchema } from '@/lib/embeds/schema'
import { shortLinkInputSchema } from '@/lib/links/schema'
import { validateShortLinkInput } from '@/lib/links/url'

// The browser checks stand in for these Zod schemas so pages don't bundle the
// validator. Zod 4 measures strings in code points, so an emoji, which is two
// UTF-16 units, counts once on the server and must count once here too.
const EMOJI = '\u{1F525}'
const LONE_HIGH = '\uD83D'
const LONE_LOW = '\uDE00'

/** Lengths around a limit, in emoji, units, and broken surrogate pairs. */
function samplesAround(limit: number): string[] {
  return [
    '',
    'a'.repeat(limit),
    'a'.repeat(limit + 1),
    EMOJI.repeat(Math.ceil(limit / 2) + 1),
    EMOJI.repeat(limit),
    EMOJI.repeat(limit + 1),
    `${EMOJI.repeat(limit - 1)}a`,
    `${EMOJI.repeat(limit - 1)}ab`,
    LONE_HIGH.repeat(limit),
    LONE_HIGH.repeat(limit + 1),
    `${LONE_LOW}${LONE_HIGH}`.repeat(Math.ceil(limit / 2)),
    `${LONE_HIGH}${EMOJI.repeat(limit - 1)}`,
  ]
}

describe('personal embed check in the browser', () => {
  it('accepts 51 emoji in a 100-character line, as the server does', () => {
    const embed = {
      ...DEFAULT_PERSONAL_EMBED,
      design: 'custom' as const,
      siteName: EMOJI.repeat(51),
    }
    expect(personalEmbedSchema.safeParse(embed).success).toBe(true)
    expect(isValidPersonalEmbed(embed)).toBe(true)
  })

  it('agrees with personalEmbedSchema on every line and length', () => {
    for (const line of Object.keys(EMBED_LIMITS) as Array<
      keyof typeof EMBED_LIMITS
    >) {
      for (const value of samplesAround(EMBED_LIMITS[line])) {
        const embed = { ...DEFAULT_PERSONAL_EMBED, [line]: value }
        expect(
          isValidPersonalEmbed(embed),
          `${line}: ${value.length} units`
        ).toBe(personalEmbedSchema.safeParse(embed).success)
      }
    }
  })
})

describe('short link check in the browser', () => {
  it('reports the same first problem as shortLinkInputSchema', () => {
    const url = 'https://example.com/a'
    for (const code of [
      'a'.repeat(64),
      'a'.repeat(65),
      EMOJI.repeat(33),
      EMOJI.repeat(64),
      EMOJI.repeat(65),
      `${'a'.repeat(63)}${EMOJI}`,
    ]) {
      const server = shortLinkInputSchema.safeParse({ url, code })
      const browser = validateShortLinkInput({ url, code })
      expect(browser.ok, `${code.length} units`).toBe(server.success)
      if (!server.success && !browser.ok)
        expect(browser.error).toBe(server.error.issues[0]?.message)
    }
  })
})
