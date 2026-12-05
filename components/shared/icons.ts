import { Infinity, AlertCircle, Copy, FileIcon, Loader2 } from 'lucide-react'

import { FlareIcon } from '@/components/shared/flare-icon'

export const Icons = {
  logo: FlareIcon,
  spinner: Loader2,
  file: FileIcon,
  alertCircle: AlertCircle,
  copy: Copy,
  infinity: Infinity,
} as const
