import { useCallback, useEffect, useState } from 'react'

import { UploadToken } from '@/types/components/profile'

import { RefusedRequest, apiRequest } from '@/lib/client/request'

import { useToast } from './use-toast'

const TOKEN_PATH = '/api/profile/upload-token'

export function useUploadToken(): UploadToken {
  const [uploadToken, setUploadToken] = useState<string | null>(null)
  const [isLoadingToken, setIsLoadingToken] = useState(true)
  const [showToken, setShowToken] = useState(false)
  const { toast } = useToast()

  // Loads the token; the flag is already up, from the start or from a reload.
  const loadToken = useCallback(() => {
    const failed = 'Try again.'
    return apiRequest<{ uploadToken: string }>(TOKEN_PATH, {
      fallback: failed,
    })
      .then((data) => setUploadToken(data.uploadToken))
      .catch((error: unknown) => {
        console.error('Error fetching upload token:', error)
        toast({
          title: 'Couldn’t load upload token',
          description: error instanceof RefusedRequest ? error.message : failed,
          variant: 'destructive',
        })
      })
      .finally(() => setIsLoadingToken(false))
  }, [toast])

  useEffect(() => {
    void loadToken()
  }, [loadToken])

  const handleLoadToken = useCallback(async () => {
    setIsLoadingToken(true)
    await loadToken()
  }, [loadToken])

  const handleRefreshToken = async () => {
    const failed = 'Try again.'
    setIsLoadingToken(true)
    try {
      const data = await apiRequest<{ uploadToken: string }>(TOKEN_PATH, {
        method: 'POST',
        fallback: failed,
      })
      setUploadToken(data.uploadToken)
      toast({
        title: 'Upload token replaced',
        description:
          'Update older tools with the new token. Named connections keep working.',
      })
    } catch (error) {
      console.error('Error refreshing upload token:', error)
      toast({
        title: 'Couldn’t replace upload token',
        description: error instanceof RefusedRequest ? error.message : failed,
        variant: 'destructive',
      })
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
