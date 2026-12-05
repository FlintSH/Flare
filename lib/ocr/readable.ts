/** Images OCR reads: not SVG, which is never rasterized. */
export function textReadable(mimeType: string) {
  return mimeType.startsWith('image/') && mimeType !== 'image/svg+xml'
}
