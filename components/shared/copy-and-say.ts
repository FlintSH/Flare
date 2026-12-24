import { copyText } from '@/lib/client/clipboard'

import { toast } from '@/hooks/use-toast'

/** Copies text and says in a toast how that went. Answers whether it worked. */
export async function copyAndSay(
  text: string,
  { done, failed, hint }: { done: string; failed: string; hint: string }
) {
  const copied = await copyText(text)
  toast(
    copied
      ? { title: done }
      : { title: failed, description: hint, variant: 'destructive' }
  )
  return copied
}
