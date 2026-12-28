#!/usr/bin/env node
// Receives Flare's file.ready webhook. Needs Node.js 20 or later, no packages.
//
//   FLARE_WEBHOOK_SECRET=whsec_YOUR-SECRET node integrations.mjs
//
// It listens on port 8787, or on PORT if you set it, and answers on any path.
// #region verify
import { createHmac, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'

// body is the raw request body, before any JSON parser has touched it. headers is
// Node's request.headers. For a Headers object, pass Object.fromEntries(headers).
function verified(body, headers, secret) {
  const timestamp = headers['x-flare-timestamp'] ?? ''
  const given = Buffer.from(headers['x-flare-signature'] ?? '')
  const expected = Buffer.from(
    'v1=' +
      createHmac('sha256', secret)
        .update(`${timestamp}.`)
        .update(body)
        .digest('hex')
  )
  // At most five minutes off. Each retry from Flare has a new timestamp.
  return (
    Math.abs(Date.now() / 1000 - Number(timestamp)) < 300 &&
    given.length === expected.length &&
    timingSafeEqual(given, expected)
  )
}
// #endregion verify

// Your code goes here. Flare gets its answer when this is done and waits only
// 10 seconds, so put slow work in a queue. If this throws, Flare gets a 500 and
// sends the event again.
async function onUpload(event) {
  console.log(event.test ? 'Test:' : 'New upload:', event.data.name)
}

const secret = process.env.FLARE_WEBHOOK_SECRET
if (!secret)
  throw new Error(
    'Set FLARE_WEBHOOK_SECRET to the signing secret Flare showed when you created the webhook.'
  )
const port = Number(process.env.PORT || 8787)

// The same event can arrive twice, so the second one waits for the first. A restart
// empties this list. Write the IDs to a database if handling an event again would
// do harm.
const handled = new Map()

createServer(async (request, response) => {
  try {
    const chunks = []
    let size = 0
    for await (const chunk of request) {
      size += chunk.length
      if (size > 64 * 1024) throw new Error('Flare never sends over 64 KiB.')
      chunks.push(chunk)
    }
    const body = Buffer.concat(chunks)
    if (!verified(body, request.headers, secret)) {
      response.writeHead(401).end()
      return
    }
    const event = JSON.parse(body.toString())
    if (event.type === 'file.ready') {
      if (!handled.has(event.id)) handled.set(event.id, onUpload(event))
      if (handled.size > 10_000) handled.delete(handled.keys().next().value)
      try {
        await handled.get(event.id)
      } catch (error) {
        handled.delete(event.id)
        throw error
      }
    }
    response.writeHead(204).end()
  } catch (error) {
    console.error(error)
    response.writeHead(500, { connection: 'close' }).end()
  }
}).listen(port, () => console.log(`Listening on port ${port}`))
