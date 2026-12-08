/**
 * How close a file must look to what a visual search describes, as an
 * instance setting. `balanced` unless an administrator chooses otherwise.
 */
export const MATCH_STRICTNESS = ['loose', 'balanced', 'strict'] as const
export type MatchStrictness = (typeof MATCH_STRICTNESS)[number]
