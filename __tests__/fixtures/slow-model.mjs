// A stand-in model process: echoes `value` after `delay` ms, never answers
// { hang: true }, and takes a moment to exit when asked to stop. Started
// with `--silent`, it never says it is ready.
process.on('SIGTERM', () => setTimeout(() => process.exit(0), 400))
process.on('message', (message) => {
  if (message.hang) return
  setTimeout(
    () => process.send({ id: message.id, result: message.value }),
    message.delay ?? 0
  )
})
process.on('disconnect', () => process.exit(0))
if (!process.argv.includes('--silent')) process.send({ ready: true })
