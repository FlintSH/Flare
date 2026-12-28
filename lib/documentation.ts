import type { BuildInfo } from '@/types/dto/updates'

const DOCUMENTATION_URL = 'https://flintsh.github.io/Flare/'

/** The handbook for this build, or one page of it such as `hosting/docker.html`. */
export function getDocumentationUrl(
  build: Pick<BuildInfo, 'version' | 'channel'>,
  page = ''
): string {
  const release =
    build.channel === 'rolling' ? 'rolling' : `versions/v${build.version}`
  return `${DOCUMENTATION_URL}${release}/${page}`
}
