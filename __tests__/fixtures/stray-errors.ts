/**
 * Preloaded into Flare's server by __tests__/server/entry.test.ts. On
 * SIGUSR2 a timer throws and a promise rejects, with nothing to catch either.
 */
process.on('SIGUSR2', () => {
  setTimeout(() => {
    throw new Error('stray timer error')
  })
  void Promise.reject(new Error('stray rejection'))
})
