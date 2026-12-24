import { toast } from '@/hooks/use-toast'

export function toastError(title: string, description?: string) {
  toast({ title, description, variant: 'destructive' })
}
