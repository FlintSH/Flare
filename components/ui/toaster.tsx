import { UploadProgress } from '@/components/dashboard/upload-progress'
import {
  Toast,
  ToastClose,
  ToastDescription,
  ToastProvider,
  ToastTitle,
  ToastViewport,
} from '@/components/ui/toast'

import { useCurrentToast } from '@/hooks/use-toast'

export function Toaster() {
  const current = useCurrentToast()
  const { id, title, description, action, ...props } = current ?? {}

  return (
    <ToastProvider>
      {/* Shares the corner with notifications, above the latest one. */}
      <UploadProgress />
      {current && (
        <Toast key={id} {...props}>
          <div className="grid min-w-0 flex-1 gap-1 [overflow-wrap:anywhere]">
            {title && <ToastTitle>{title}</ToastTitle>}
            {description && <ToastDescription>{description}</ToastDescription>}
            {action && <div className="mt-2">{action}</div>}
          </div>
          <ToastClose />
        </Toast>
      )}
      <ToastViewport />
    </ToastProvider>
  )
}
