import { useState } from 'react'

import { useQueryClient } from '@tanstack/react-query'

import { RefusedRequest, apiRequest } from '@/lib/client/request'

import { toastError } from '@/hooks/toast-error'

import {
  accountKey,
  useAccountQuery,
  useSessionScope,
} from './use-account-query'
import { useToast } from './use-toast'

const TOKEN_PATH = '/api/profile/upload-token'
type Answer = { uploadToken: string }

export function useUploadToken() {
  const client = useQueryClient()
  const scope = useSessionScope()
  const { data, isFetching, refetch } = useAccountQuery<Answer>(
    'upload-token',
    TOKEN_PATH
  )
  const [replacing, setReplacing] = useState(false)
  const [showToken, setShowToken] = useState(false)
  const { toast } = useToast()

  const handleRefreshToken = async () => {
    setReplacing(true)
    try {
      const answer = await apiRequest<Answer>(TOKEN_PATH, {
        method: 'POST',
        fallback: 'Try again.',
      })
      const queryKey = accountKey('upload-token', scope, TOKEN_PATH)
      // A read still under way could bring the old token back.
      await client.cancelQueries({ queryKey })
      client.setQueryData(queryKey, answer)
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
    setReplacing(false)
  }

  return {
    uploadToken: data?.uploadToken,
    isLoadingToken: (isFetching && !data) || replacing,
    showToken,
    setShowToken,
    handleLoadToken: () => void refetch(),
    handleRefreshToken,
  }
}
