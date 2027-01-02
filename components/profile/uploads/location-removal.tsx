import { useState } from 'react'

import { useMutation } from '@tanstack/react-query'

import { SwitchRow } from '@/components/shared/switch-row'

import { apiRequest, errorMessage } from '@/lib/client/request'

import { toastError } from '@/hooks/toast-error'

const SAVE_FAILED = 'Couldn’t save your change. Try again.'

/** Saves as soon as it is switched, and switches back if that fails. */
export function LocationRemoval({ initial }: { initial: boolean }) {
  const [on, setOn] = useState(initial)
  const { mutate, isPending } = useMutation({
    networkMode: 'always',
    mutationFn: (removeLocation: boolean) =>
      apiRequest('/api/profile/upload-preferences', {
        method: 'PATCH',
        body: { removeLocation },
        fallback: SAVE_FAILED,
      }),
    onMutate: setOn,
    onError: (error, removeLocation) => {
      setOn(!removeLocation)
      toastError(
        'Couldn’t change location removal',
        errorMessage(error, SAVE_FAILED)
      )
    },
  })
  return (
    <SwitchRow
      label="Remove location from photos and videos"
      hint="Takes the GPS data out of new uploads."
      checked={on}
      disabled={isPending}
      onCheckedChange={(checked) => mutate(checked)}
    />
  )
}
