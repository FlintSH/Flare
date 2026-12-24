/** Dotted paths into T, such as `storage.s3.bucket`, to values of type Value. */
export type PathTo<T, Value = unknown> = {
  [K in keyof T & string]-?:
    | (T[K] extends Value | undefined ? K : never)
    | (T[K] extends object | undefined
        ? `${K}.${PathTo<NonNullable<T[K]>, Value>}`
        : never)
}[keyof T & string]

export function readPath(source: object, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (value, key) => (value as Record<string, unknown>)[key],
      source
    )
}

/** A copy of `source` with `value` at `path`; the rest is shared. */
export function withValue<T extends object>(
  source: T,
  path: string,
  value: unknown
): T {
  const [key, ...rest] = path.split('.')
  const inner = (source as Record<string, unknown>)[key] as object
  return {
    ...source,
    [key]: rest.length ? withValue(inner, rest.join('.'), value) : value,
  }
}
