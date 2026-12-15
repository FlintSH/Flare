/** Preserve the last suffix verbatim. A leading dot alone marks a hidden file. */
export function fileExtension(name: string) {
  const dot = name.lastIndexOf('.')
  return dot > 0 && /^[a-z0-9]{1,16}$/i.test(name.slice(dot + 1))
    ? name.slice(dot)
    : ''
}
