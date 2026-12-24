import { useCallback, useEffect, useState } from 'react'

import { UploadToken } from '@/types/components/profile'

import { RefusedRequest, apiRequest } from '@/lib/client/request'

import { toastError } from '@/hooks/toast-error'

import { useToast } from './use-toast'

const TOKEN_PATH = '/api/profile/upload-token'

export function useUploadToken(): UploadToken {
  const [uploadToken, setUploadToken] = useState<string | null>(null)
  const [isLoadingToken, setIsLoadingToken] = useState(true)
  const [showToken, setShowToken] = useState(false)
  const { toast } = useToast()

  // Loads the token; the flag is already up, from the start or from a reload.
  const loadToken = useCallback(() => {
    return apiRequest<{ uploadToken: string }>(TOKEN_PATH, {
      fallback: 'Try again.',
    })
      .then((data) => setUploadToken(data.uploadToken))
      .catch((error: unknown) => {
        toastError(
          'Couldn’t load upload token',
          error instanceof RefusedRequest ? error.message : 'Try again.'
        )
      })
      .finally(() => setIsLoadingToken(false))
  }, [])

  useEffect(() => {
    void loadToken()
  }, [loadToken])

  const handleLoadToken = useCallback(async () => {
    setIsLoadingToken(true)
    await loadToken()
  }, [loadToken])

  const handleRefreshToken = async () => {
    setIsLoadingToken(true)
    try {
      const data = await apiRequest<{ uploadToken: string }>(TOKEN_PATH, {
        method: 'POST',
        fallback: 'Try again.',
      })
      setUploadToken(data.uploadToken)
      toast({
        title: 'Upload token replaced',
        description:
          'Update older tools with the new token. Named connections keep working.',
      })
    } catch (error) {
      toastError(
        'Couldn’t replace upload token',
        error instanceof RefusedRequest ? error.message : 'Try again.'
      )
    }
    setIsLoadingToken(false)
  }

  return {
    uploadToken,
    isLoadingToken,
    showToken,
    setShowToken,
    handleLoadToken,
    handleRefreshToken,
  }
}
