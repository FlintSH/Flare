import { fileTypeFromBuffer } from 'file-type'

/** Lowercase base MIME type without parameters such as `; charset=utf-8`. */
export function normalizeMimeType(mime: string): string {
  return mime.split(';', 1)[0]?.trim().toLowerCase() ?? ''
}

// video/audio subtypes vary wildly between browsers — just match on the prefix
const FLEXIBLE_PREFIXES = ['video/', 'audio/']

/** Raster image formats that browsers and sites commonly mis-extension (e.g. WebP saved as .jpg). */
const RASTER_IMAGE_TYPES = new Set(
  'jpeg jpg pjpeg png gif webp avif bmp x-ms-bmp x-bmp tiff tif heic heif heic-sequence heif-sequence jxl x-icon vnd.microsoft.icon vnd.adobe.photoshop x-photoshop x-canon-cr2 x-nikon-nef x-sony-arw x-adobe-dng x-olympus-orf x-panasonic-rw2 x-fuji-raf'
    .split(' ')
    .map((sub) => `image/${sub}`)
)

// ZIP and its many vendor spellings. Windows reports x-zip-compressed which
// does not match the detected application/zip (GitHub #174).
const ZIP_TYPES = new Set([
  'application/zip',
  'application/x-zip-compressed',
  'application/x-zip',
  'application/zip-compressed',
  'multipart/x-zip',
])

// Groups of MIME types that are functionally equivalent. The byte-detected type
// and the browser-claimed type frequently disagree on these, yet both are
// legitimate, so a match anywhere within a group is accepted (in either
// direction).
const MIME_EQUIVALENCE_GROUPS: string[][] = [
  [...ZIP_TYPES],
  [
    'application/gzip',
    'application/x-gzip',
    'application/x-gunzip',
    'application/gzip-compressed',
    'application/x-compressed-tar',
    'application/x-tar',
  ],
  ['application/x-7z-compressed', 'application/x-7z'],
  ['application/x-rar-compressed', 'application/vnd.rar', 'application/x-rar'],
  ['application/x-tar', 'application/tar', 'application/x-gtar'],
  ['application/x-bzip2', 'application/bzip2', 'application/x-bzip'],
  ['application/x-xz', 'application/xz', 'application/x-lzma'],
  ['application/zstd', 'application/x-zstd'],
  ['application/pdf', 'application/x-pdf', 'application/postscript'],
  ['application/rtf', 'text/rtf', 'text/richtext'],
  ['image/jpeg', 'image/jpg', 'image/pjpeg'],
  ['image/bmp', 'image/x-ms-bmp', 'image/x-bmp'],
  ['image/tiff', 'image/tif'],
  ['image/x-icon', 'image/vnd.microsoft.icon', 'image/ico'],
  ['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence'],
  [
    'image/vnd.adobe.photoshop',
    'image/x-photoshop',
    'application/photoshop',
    'application/x-photoshop',
  ],
  // The mp4 container is used for both audio (m4a) and video; detection and the
  // browser often pick different prefixes for the very same file.
  [
    'video/mp4',
    'video/quicktime',
    'video/x-m4v',
    'video/3gpp',
    'video/3gpp2',
    'audio/mp4',
    'audio/x-m4a',
    'audio/m4a',
    'audio/aac',
    'application/mp4',
  ],
  // WebM is a subset of Matroska, and carries both audio-only and video streams.
  ['video/webm', 'audio/webm', 'video/x-matroska', 'audio/x-matroska'],
  // Ogg containers carry audio, video, opus, or vorbis under either prefix.
  ['application/ogg', 'audio/ogg', 'video/ogg', 'audio/opus', 'audio/vorbis'],
  // Legacy Microsoft Compound File Binary (CFB) formats (.doc, .xls, .ppt, .msi).
  [
    'application/x-cfb',
    'application/msword',
    'application/vnd.ms-excel',
    'application/vnd.ms-powerpoint',
    'application/x-msi',
    'application/vnd.ms-outlook',
    'application/vnd.visio',
  ],
  // Fonts carry both font/* and legacy application/* spellings.
  ['font/woff', 'application/font-woff', 'application/x-font-woff'],
  ['font/woff2', 'application/font-woff2'],
  ['font/ttf', 'application/x-font-ttf', 'application/font-sfnt'],
  ['font/otf', 'application/x-font-otf', 'application/font-sfnt'],
  // SQLite databases.
  ['application/x-sqlite3', 'application/vnd.sqlite3', 'application/sqlite3'],
  // Executables, installers, packages, and disk images.
  [
    'application/x-msdownload',
    'application/vnd.microsoft.portable-executable',
    'application/x-dosexec',
    'application/x-msdos-program',
    'application/x-executable',
  ],
  [
    'application/x-debian-package',
    'application/vnd.debian.binary-package',
    'application/x-unix-archive',
  ],
]

// Formats that are physically ZIP archives. file-type usually reports the
// generic application/zip for these while the browser sends the specific type.
const ZIP_CONTAINER_FORMATS = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/vnd.oasis.opendocument.presentation',
  'application/vnd.oasis.opendocument.graphics',
  'application/java-archive',
  'application/x-java-archive',
  'application/vnd.android.package-archive',
  'application/x-xpinstall',
  'application/x-chrome-extension',
  'application/vnd.google-earth.kmz',
  'model/3mf',
])

const XML_TYPES = new Set(['application/xml', 'text/xml'])
const isZipContainer = (mime: string) =>
  ZIP_CONTAINER_FORMATS.has(mime) || mime.endsWith('+zip')
const isXmlVariant = (mime: string) =>
  XML_TYPES.has(mime) || mime.endsWith('+xml')
const inSameGroup = (a: string, b: string) =>
  MIME_EQUIVALENCE_GROUPS.some(
    (group) => group.includes(a) && group.includes(b)
  )

export function mimeTypesMatch(detected: string, claimed: string): boolean {
  const a = normalizeMimeType(detected)
  const b = normalizeMimeType(claimed)
  return (
    a === b ||
    inSameGroup(a, b) ||
    // Windows can label a ZIP-based workbook with the legacy Excel type (#352).
    (b === 'application/vnd.ms-excel' &&
      (ZIP_TYPES.has(a) ||
        a ===
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')) ||
    (ZIP_TYPES.has(a) && isZipContainer(b)) ||
    (ZIP_TYPES.has(b) && isZipContainer(a)) ||
    (XML_TYPES.has(a) && isXmlVariant(b)) ||
    (XML_TYPES.has(b) && isXmlVariant(a)) ||
    (RASTER_IMAGE_TYPES.has(a) && RASTER_IMAGE_TYPES.has(b)) ||
    FLEXIBLE_PREFIXES.some((p) => a.startsWith(p) && b.startsWith(p))
  )
}

/**
 * Whether bytes read as text: none of the control bytes that the MIME
 * Sniffing Standard calls binary, and no PDF, which can do without them.
 */
function readsAsText(bytes: Buffer): boolean {
  if (/^%PDF-\d/.test(bytes.toString('latin1', 0, 6))) return false
  return !bytes.some(
    (byte) =>
      byte < 0x09 ||
      byte === 0x0b ||
      (byte > 0x0d && byte < 0x20 && byte !== 0x1b)
  )
}

// can't detect text-based formats (html, json, etc.) — those fall through
// as valid since they're already sandboxed when served.
export async function validateFileType(
  buffer: Buffer,
  claimedMimeType: string
): Promise<{
  valid: boolean
  detectedType: string | null
  preferredType?: string | null
}> {
  const detected = await fileTypeFromBuffer(buffer)
  if (!detected) return { valid: true, detectedType: null }

  const claimed = normalizeMimeType(claimedMimeType)
  if (mimeTypesMatch(detected.mime, claimed)) {
    const preferredType =
      detected.mime !== claimed &&
      RASTER_IMAGE_TYPES.has(detected.mime) &&
      RASTER_IMAGE_TYPES.has(claimed) &&
      !inSameGroup(detected.mime, claimed)
        ? detected.mime
        : undefined
    return {
      valid: true,
      detectedType: detected.mime,
      ...(preferredType ? { preferredType } : {}),
    }
  }
  // Some formats are recognized by two or three letters, so prose that begins
  // with BM, MZ, GIF, ID3 or %PDF looks like one.
  return {
    valid: claimed.startsWith('text/') && readsAsText(buffer),
    detectedType: detected.mime,
  }
}
