'use client'

import { useSyncExternalStore } from 'react'

import { type TrayState, uploadTray } from '@/lib/uploads/tray'

const EMPTY: TrayState = {
  files: [],
  batch: 0,
  activityId: 0,
  pausedBy: null,
  pause: { kind: 'none' },
  speed: null,
  batchRootFolder: null,
}

/** This tab's upload tray and what is in it. */
export function useUploadTray() {
  const tray = uploadTray()
  const state = useSyncExternalStore(tray.subscribe, tray.getState, () => EMPTY)
  return { tray, ...state }
}
