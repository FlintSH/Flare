/** Plugin and Flare versions: `1.2.3`, with an optional `-beta.1`. */
export function parseVersion(version: string): number[] | null {
  const match =
    /^(\d{1,9})(?:\.(\d{1,9}))?(?:\.(\d{1,9}))?(?:-[0-9A-Za-z.-]+)?$/.exec(
      version
    )
  if (!match) return null
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)]
}

/** Negative when `left` is older; prerelease labels are ignored. */
export function compareVersions(left: string, right: string) {
  const a = parseVersion(left) ?? [0, 0, 0]
  const b = parseVersion(right) ?? [0, 0, 0]
  for (let index = 0; index < 3; index++)
    if (a[index] !== b[index]) return a[index] - b[index]
  return 0
}
