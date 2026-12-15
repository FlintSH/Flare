/** Preserve the last suffix verbatim. A leading dot alone marks a hidden file. */
export function fileExtension(name: string) {
  const dot = name.lastIndexOf('.')
  return dot > 0 && /^[a-z0-9]{1,16}$/i.test(name.slice(dot + 1))
    ? name.slice(dot)
    : ''
}

/** The archive reader distinguishes a TAR bundle from a single GZIP member by name. */
export function renameExtension(name: string) {
  return /\.tar\.gz$/i.test(name) ? name.slice(-7) : fileExtension(name)
}
