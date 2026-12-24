import { Infinity, AlertCircle, FileIcon, Loader2 } from 'lucide-react'

import { FlareIcon } from '@/components/shared/flare-icon'

export const Icons = {
  logo: FlareIcon,
  spinner: Loader2,
  file: FileIcon,
  alertCircle: AlertCircle,
  infinity: Infinity,
} as const
