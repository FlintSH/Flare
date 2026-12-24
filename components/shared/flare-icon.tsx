import Image from '@/components/shared/image'

export function FlareIcon(
  props: Omit<React.ComponentProps<typeof Image>, 'src' | 'alt'>
) {
  return (
    <Image src="/icon.svg" width={24} height={24} alt="Flare Logo" {...props} />
  )
}
