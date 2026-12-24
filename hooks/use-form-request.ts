import { useState } from 'react'

/** Whether a form's request is running, then its message or why it failed. */
export function useFormRequest() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const run = async (request: () => Promise<void>) => {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await request()
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error))
    }
    setBusy(false)
  }
  return { busy, error, setError, message, setMessage, run }
}
