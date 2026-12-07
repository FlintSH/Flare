/** Who a plugin runs for, as Runs for offers it. */
export const AUDIENCE_WORDS = {
  everyone: 'Everyone',
  'opt-in': 'People who turn it on',
} as const

export type Audience = keyof typeof AUDIENCE_WORDS
