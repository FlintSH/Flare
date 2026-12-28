import * as LabelPrimitive from '@radix-ui/react-label'

import { styled } from '@/components/ui/styled'

const Label = styled(
  LabelPrimitive.Root,
  'text-sm font-medium leading-snug peer-disabled:cursor-not-allowed peer-disabled:opacity-70'
)

export { Label }
