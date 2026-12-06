import type { PluginProblem } from '@/lib/plugins/manifest'

/** "Line 4: …", for a problem Flare found at a place in the source. */
export function problemWords(problem: PluginProblem) {
  return problem.line
    ? `Line ${problem.line}: ${problem.message}`
    : problem.message
}
