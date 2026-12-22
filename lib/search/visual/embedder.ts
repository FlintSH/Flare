import { loggers } from '@/lib/logger'
import { childScriptPath } from '@/lib/runtime/child-scripts'
import { modelProcess } from '@/lib/runtime/model-process'

import { modelDirectory } from './model'

const embedder = modelProcess({
  key: 'flare.search.visualEmbedder',
  name: 'Visual search embedder',
  script: () => childScriptPath('scripts/visual-search/embedder.mjs'),
  args: () => [modelDirectory().path],
  // Stops after five idle minutes, returning its memory.
  idleMs: 5 * 60 * 1000,
  requestMs: 60 * 1000,
  logger: loggers.visualSearch,
})

/** A unit-length vector for a search query. */
export async function embedText(text: string): Promise<Float32Array> {
  const [vector] = await embedder.request<Float32Array[]>({
    kind: 'text',
    text,
  })
  return vector
}

/**
 * One unit-length vector for each frame. Frames are 224 × 224 RGB, 3 bytes
 * a pixel, as `frames.ts` makes them.
 */
export function embedFrames(frames: Buffer[]): Promise<Float32Array[]> {
  return embedder.request<Float32Array[]>({ kind: 'image', frames })
}
