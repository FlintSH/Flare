import { useState } from 'react'

import {
  readAnswer,
  refusal,
  retryable,
  sendRequest,
} from '@/lib/client/request'

import { useRequestLifetime } from '@/hooks/use-request-lifetime'

const FAILED = 'Couldn’t extract text. Try again.'

type OcrAnswer = {
  success?: boolean
  text?: string
  confidence?: number | null
  error?: string
}

type OcrDialogState = {
  text: string | null
  confidence: number | null
  notice: string | null
  error: string | null
  canRetry: boolean
}

const EMPTY: OcrDialogState = {
  text: null,
  confidence: null,
  notice: null,
  error: null,
  canRetry: false,
}

/** Asks for the text; answers what the dialog shows for it. */
async function requestOcr(
  url: string,
  signal: AbortSignal
): Promise<OcrDialogState> {
  const response = await sendRequest(url, { signal })
  if (!response.ok) {
    const refused = await refusal(response, FAILED)
    // Access errors need a password or permission, not another attempt.
    return { ...EMPTY, error: refused.message, canRetry: retryable(refused) }
  }
  const answer = await readAnswer<OcrAnswer>(response, {
    signal,
    whole: true,
  }).catch(() => null)
  // Recognition continues on the server; asking again later returns the text.
  if (response.status === 202)
    return {
      ...EMPTY,
      notice:
        answer?.error ??
        'Flare is still reading this image. Check again in a moment.',
      canRetry: true,
    }
  if (answer?.success)
    return {
      ...EMPTY,
      text: answer.text ?? '',
      confidence: answer.confidence ?? null,
    }
  return { ...EMPTY, error: answer?.error ?? FAILED, canRetry: true }
}

/**
 * Extracting an image's text from its OCR address: `extract()` asks, and the
 * dialog opens with the answer, including busy, limited, still-running and
 * failed requests with a way to ask again. Nothing happens after the
 * component that asked has gone.
 */
export function useOcr(url: string | undefined) {
  const lifetime = useRequestLifetime()
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState(EMPTY)

  const extract = async () => {
    const { signal } = lifetime.current
    if (!url || signal.aborted) return
    setLoading(true)
    await requestOcr(url, signal)
      .catch(() => ({ ...EMPTY, error: FAILED, canRetry: true }))
      .then((state) => {
        if (signal.aborted) return
        setResult(state)
        setOpen(true)
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false)
      })
  }

  return {
    loading,
    extract,
    /** The `OcrDialog` props for this image. */
    dialog: {
      isOpen: open,
      onOpenChange: setOpen,
      isLoading: loading,
      text: result.text,
      confidence: result.confidence,
      notice: result.notice,
      error: result.error,
      onRetry: result.canRetry ? () => void extract() : undefined,
    },
  }
}
