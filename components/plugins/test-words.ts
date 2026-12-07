import type { TestReport } from '@/lib/plugins/tests'

/**
 * "all 3 passed", "1 of 3 failed, 1 not run", "2 of 3 passed, 1 not run":
 * tests the time limit left out are never counted as passed.
 */
export function testOutcome({ results, passed, failed, notRun }: TestReport) {
  const total = results.length + notRun
  const outcome = failed
    ? `${failed} of ${total} failed`
    : notRun
      ? `${passed} of ${total} passed`
      : `all ${passed} passed`
  return `${outcome}${notRun ? `, ${notRun} not run` : ''}`
}
