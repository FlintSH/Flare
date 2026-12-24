import { fileTypeFromBuffer } from 'file-type'

export interface FileValidationResult {
  valid: boolean
  detectedType: string | null
  /**
   * Set when the bytes identify a more accurate MIME type that should be
   * recorded instead of the claimed one (for example a `.jpg` whose actual
   * bytes are WebP, or an unknown `application/octet-stream` binary).
   */
  preferredType?: string | null
}

/** Lowercase base MIME type without parameters such as `; charset=utf-8`. */
export function normalizeMimeType(mime: string): string {
  return mime.split(';', 1)[0]?.trim().toLowerCase() ?? ''
}

// video/audio subtypes vary wildly between browsers — just match on the prefix
const FLEXIBLE_PREFIXES = ['video/', 'audio/']

/** Raster image formats that browsers and sites commonly mis-extension (e.g. WebP saved as .jpg). */
const RASTER_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/pjpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/x-ms-bmp',
  'image/x-bmp',
  'image/tiff',
  'image/tif',
  'image/heic',
  'image/heif',
  'image/heic-sequence',
  'image/heif-sequence',
  'image/jxl',
  'image/x-icon',
  'image/vnd.microsoft.icon',
  'image/vnd.adobe.photoshop',
  'image/x-photoshop',
  'image/x-canon-cr2',
  'image/x-nikon-nef',
  'image/x-sony-arw',
  'image/x-adobe-dng',
  'image/x-olympus-orf',
  'image/x-panasonic-rw2',
  'image/x-fuji-raf',
])

// Groups of MIME types that are functionally equivalent. The byte-detected type
// and the browser-claimed type frequently disagree on these, yet both are
// legitimate, so a match anywhere within a group is accepted (in either
// direction).
const MIME_EQUIVALENCE_GROUPS: string[][] = [
  // ZIP and its many vendor spellings. Windows reports x-zip-compressed which
  // does not match the detected application/zip (GitHub #174).
  [
    'application/zip',
    'application/x-zip-compressed',
    'application/x-zip',
    'application/zip-compressed',
    'multipart/x-zip',
  ],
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
  ['application/xml', 'text/xml', 'image/svg+xml'],
  ['audio/mpeg', 'audio/mp3', 'audio/mpeg3', 'audio/x-mpeg-3'],
  ['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave'],
  ['audio/flac', 'audio/x-flac'],
  ['audio/midi', 'audio/x-midi'],
  ['audio/aiff', 'audio/x-aiff'],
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
  'application/epub+zip',
  'application/java-archive',
  'application/x-java-archive',
  'application/vnd.android.package-archive',
  'application/x-xpinstall',
  'application/x-chrome-extension',
  'application/vnd.comicbook+zip',
  'application/vnd.google-earth.kmz',
  'model/3mf',
])

const ZIP_TYPES = new Set([
  'application/zip',
  'application/x-zip-compressed',
  'application/x-zip',
  'application/zip-compressed',
  'multipart/x-zip',
])

const XML_TYPES = new Set(['application/xml', 'text/xml'])

function isZipContainer(mime: string): boolean {
  return ZIP_CONTAINER_FORMATS.has(mime) || mime.endsWith('+zip')
}

function isXmlVariant(mime: string): boolean {
  return XML_TYPES.has(mime) || mime.endsWith('+xml')
}

function inSameGroup(a: string, b: string): boolean {
  return MIME_EQUIVALENCE_GROUPS.some(
    (group) => group.includes(a) && group.includes(b)
  )
}

export function mimeTypesMatch(detected: string, claimed: string): boolean {
  const a = normalizeMimeType(detected)
  const b = normalizeMimeType(claimed)
  if (a === b) return true

  if (inSameGroup(a, b)) return true

  // Windows can label a ZIP-based workbook with the legacy Excel type (#352).
  if (
    b === 'application/vnd.ms-excel' &&
    (ZIP_TYPES.has(a) ||
      a === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  )
    return true

  // A generic ZIP detection is compatible with any known zip-based document or
  // archive type (and vice versa), since they share the same container bytes.
  if (ZIP_TYPES.has(a) && isZipContainer(b)) return true
  if (ZIP_TYPES.has(b) && isZipContainer(a)) return true

  // XML detection is compatible with any structured +xml format (SVG, XHTML, GPX, etc.).
  if (XML_TYPES.has(a) && isXmlVariant(b)) return true
  if (XML_TYPES.has(b) && isXmlVariant(a)) return true

  // Two raster image formats (for example a WebP or PNG saved with a .jpg
  // extension) are both still images; the caller records the real byte type.
  if (RASTER_IMAGE_TYPES.has(a) && RASTER_IMAGE_TYPES.has(b)) return true

  if (FLEXIBLE_PREFIXES.some((p) => a.startsWith(p) && b.startsWith(p))) {
    return true
  }

  return false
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
): Promise<FileValidationResult> {
  const detected = await fileTypeFromBuffer(buffer)

  if (!detected) {
    return { valid: true, detectedType: null }
  }

  const normalizedClaim = normalizeMimeType(claimedMimeType)
  if (mimeTypesMatch(detected.mime, normalizedClaim)) {
    // When a raster image's extension disagrees with its actual bytes (e.g. a
    // WebP saved as .jpg), prefer the real byte-detected image type so
    // thumbnails and Content-Type match the stored bytes.
    const preferredType =
      detected.mime !== normalizedClaim &&
      RASTER_IMAGE_TYPES.has(detected.mime) &&
      RASTER_IMAGE_TYPES.has(normalizedClaim) &&
      !inSameGroup(detected.mime, normalizedClaim)
        ? detected.mime
        : null
    return {
      valid: true,
      detectedType: detected.mime,
      ...(preferredType ? { preferredType } : {}),
    }
  }

  // Some formats are recognized by two or three letters, so prose that begins
  // with BM, MZ, GIF, ID3 or %PDF looks like one.
  if (normalizedClaim.startsWith('text/') && readsAsText(buffer))
    return { valid: true, detectedType: detected.mime }

  return { valid: false, detectedType: detected.mime }
}
