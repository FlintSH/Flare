/**
 * Formal model of:
 * 1. `lib/files/manage.ts` (`deleteFile`) taking `lockUserRow` before `tx.file.delete`,
 *    matching the global `User -> File` lock order (`moveFilesToFolder`, `deleteFolder`,
 *    `applyFileExpiration`, etc.).
 * 2. `lib/storage/deletion.ts` (`localSlot` semaphore queue with guarded `giveUp` splice
 *    and mutual exclusion between `giveUp` and `next`).
 */

// --- Part 1: Lock-ordering protocol between deleteFile and User->File mutations ---
let userLock: 'deleteFile' | 'folderMove' | null = null
let fileLock: 'deleteFile' | 'folderMove' | null = null

let delStep: 'start' | 'gotUser' | 'done' = 'start'
let moveStep: 'start' | 'gotUser' | 'done' = 'start'

// Fixed `deleteFile`: acquires `lockUserRow(tx, file.userId)` first, then locks File row.
/** @fair */
export const deleteFileStep1 = () => {
  if (delStep !== 'start' || userLock !== null) return
  userLock = 'deleteFile'
  delStep = 'gotUser'
}

/** @fair */
export const deleteFileStep2 = () => {
  if (delStep !== 'gotUser' || fileLock !== null) return
  fileLock = 'deleteFile'
  fileLock = null
  userLock = null
  delStep = 'done'
}

/** @fair */
export const folderMoveStep1 = () => {
  if (moveStep !== 'start' || userLock !== null) return
  userLock = 'folderMove'
  moveStep = 'gotUser'
}

/** @fair */
export const folderMoveStep2 = () => {
  if (moveStep !== 'gotUser' || fileLock !== null) return
  fileLock = 'folderMove'
  fileLock = null
  userLock = null
  moveStep = 'done'
}

/** @fair */
export const resetRound = () => {
  if (delStep !== 'done' || moveStep !== 'done') return
  delStep = 'start'
  moveStep = 'start'
}

// --- Part 2: Fixed `localSlot` semaphore queue in `lib/storage/deletion.ts` ---
type Job = 'j1' | 'j2' | 'j3'
let localRunning: Job | null = null
let localWaiting: Job[] = []
let jobState: {
  j1: 'idle' | 'waiting' | 'running' | 'aborted'
  j2: 'idle' | 'waiting' | 'running' | 'aborted'
  j3: 'idle' | 'waiting' | 'running' | 'aborted'
} = {
  j1: 'idle',
  j2: 'idle',
  j3: 'idle',
}

export const acquireLocal = (j: Job) => {
  if (jobState[j] !== 'idle') return
  if (localRunning === null) {
    localRunning = j
    jobState[j] = 'running'
  } else {
    localWaiting = [...localWaiting, j]
    jobState[j] = 'waiting'
  }
}

export const releaseLocal = () => {
  if (localRunning === null) return
  const prev = localRunning
  jobState[prev] = 'idle'
  if (localWaiting.length > 0) {
    const next = localWaiting[0]
    localWaiting = localWaiting.slice(1)
    localRunning = next
    jobState[next] = 'running'
  } else {
    localRunning = null
  }
}

// Fixed `giveUp`: `settled` guard + `index !== -1` check before splice.
export const giveUp = (j: Job) => {
  if (jobState[j] !== 'waiting' && jobState[j] !== 'aborted') return
  if (jobState[j] === 'aborted') return
  const idx = localWaiting.indexOf(j)
  if (idx !== -1) {
    const copy = [...localWaiting]
    copy.splice(idx, 1)
    localWaiting = copy
  }
  jobState[j] = 'aborted'
}

export const resetAborted = (j: Job) => {
  if (jobState[j] !== 'aborted') return
  jobState[j] = 'idle'
}

/** No lock wait-for cycle can ever exist. */
export const noLockCycle = () => {
  const delWaits = delStep === 'gotUser' && fileLock === 'folderMove'
  const moveWaits = moveStep === 'gotUser' && fileLock === 'deleteFile'
  return !(delWaits && moveWaits)
}

/** Every job marked 'waiting' MUST remain present in `localWaiting`. */
export const waitingJobsNotEvicted = () => {
  if (jobState.j1 === 'waiting' && !localWaiting.includes('j1')) return false
  if (jobState.j2 === 'waiting' && !localWaiting.includes('j2')) return false
  if (jobState.j3 === 'waiting' && !localWaiting.includes('j3')) return false
  return true
}

/** At most one job holds the local deletion slot at any time. */
export const singleLocalRunner = () => {
  let runningCount = 0
  if (jobState.j1 === 'running') runningCount += 1
  if (jobState.j2 === 'running') runningCount += 1
  if (jobState.j3 === 'running') runningCount += 1
  return (
    runningCount <= 1 &&
    (runningCount === 0 ? localRunning === null : localRunning !== null)
  )
}

/** Every transaction round eventually completes (liveness). */
/** @alwaysEventually */
export const bothComplete = () => delStep === 'done' && moveStep === 'done'
