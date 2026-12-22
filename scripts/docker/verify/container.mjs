// The helper that scripts/docker/verify.mjs runs inside the container.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

/**
 * Starts inside.mjs with `exec`, a command such as `docker exec -i NAME`,
 * from `mount`, where the container sees this folder.
 */
export function enter(exec, mount) {
  const [program, ...args] = exec.split(/\s+/)
  const script = `${mount}/inside.mjs`
  const helper = spawn(program, [...args, 'bun', script])
  const mails = []
  const webhooks = []
  const waiting = new Map()
  let asked = 0
  let complaint = ''
  helper.stderr.on('data', (chunk) => {
    complaint = (complaint + chunk).slice(-2000)
  })
  helper.stdin.on('error', () => {})

  const ready = new Promise((resolve, reject) => {
    const lost = (reason) => {
      const said = complaint.trim().split('\n').pop() || reason
      const error = new Error(`the container couldn't run ${script}: ${said}`)
      reject(error)
      for (const { reject: refuse } of waiting.values()) refuse(error)
      waiting.clear()
    }
    helper.on('error', (error) => lost(error.message))
    helper.on('exit', (code, signal) => lost(`it ended with ${signal ?? code}`))
    createInterface({ input: helper.stdout }).on('line', (line) => {
      const message = JSON.parse(line)
      if (message.ready) return resolve(message.ready)
      if (message.mail) return mails.push(message.mail)
      if (message.webhook) return webhooks.push(message.webhook)
      const request = waiting.get(message.id)
      waiting.delete(message.id)
      if (message.error) request?.reject(new Error(message.error))
      else request?.resolve(message.answer)
    })
  })
  // Whoever asks for it hears about a failure.
  ready.catch(() => {})

  return {
    /** What the helper found when it started, and the ports it listens on. */
    ready,
    /** The mail and webhooks Flare sent it so far. */
    mails,
    webhooks,
    /** Its answer to one of the requests inside.mjs lists. */
    async ask(request) {
      await ready
      return new Promise((resolve, reject) => {
        const id = ++asked
        waiting.set(id, { resolve, reject })
        helper.stdin.write(`${JSON.stringify({ id, ...request })}\n`)
      })
    },
    /** Ends it: it stops when its input does, wherever `exec` ran it. */
    leave() {
      return new Promise((resolve) => {
        if (helper.exitCode !== null || helper.pid === undefined)
          return resolve()
        helper.once('exit', resolve)
        helper.stdin.end()
      })
    },
  }
}
