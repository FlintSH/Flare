import { useEffect, useEffectEvent, useState } from 'react'

import {
  type DropSnapshot,
  captureDropSnapshot,
} from '@/lib/uploads/drop-entries'

/** Files or folders dropped anywhere on the page; whether some are being dragged now. */
export function useDropAnywhere(
  onSnapshot: (snapshot: DropSnapshot) => void,
  /** Files were dragged onto the page. */
  onStart?: () => void
) {
  const [dragging, setDragging] = useState(false)
  const handleDrop = useEffectEvent((snapshot: DropSnapshot) =>
    onSnapshot(snapshot)
  )
  const handleStart = useEffectEvent(() => onStart?.())
  useEffect(() => {
    let depth = 0
    const carriesFiles = (event: DragEvent) =>
      Array.from(event.dataTransfer?.types ?? []).includes('Files')
    const enter = (event: DragEvent) => {
      if (!carriesFiles(event)) return
      if (!depth) handleStart()
      depth += 1
      setDragging(true)
    }
    const leave = (event: DragEvent) => {
      if (!carriesFiles(event)) return
      depth = Math.max(0, depth - 1)
      if (!depth) setDragging(false)
    }
    const over = (event: DragEvent) => {
      if (carriesFiles(event)) event.preventDefault()
    }
    const drop = (event: DragEvent) => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      depth = 0
      setDragging(false)
      handleDrop(captureDropSnapshot(event.dataTransfer))
    }
    document.addEventListener('dragenter', enter)
    document.addEventListener('dragleave', leave)
    document.addEventListener('dragover', over)
    document.addEventListener('drop', drop)
    return () => {
      document.removeEventListener('dragenter', enter)
      document.removeEventListener('dragleave', leave)
      document.removeEventListener('dragover', over)
      document.removeEventListener('drop', drop)
    }
  }, [])
  return dragging
}
