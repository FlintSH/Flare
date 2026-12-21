import {
  type FileIconKey,
  type FileTypeInput,
  fileIcon,
} from '@/lib/files/file-kind'

import { escapeAttr } from './escape'

function svg(body: string, className = 'h-4 w-4'): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="${escapeAttr(className)}" aria-hidden="true">${body}</svg>`
}

export const iconSvg = {
  arrowLeft: (className = 'h-4 w-4') =>
    svg('<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>', className),
  arrowRight: (className = 'h-4 w-4') =>
    svg('<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>', className),
  lock: (className = 'h-4 w-4') =>
    svg(
      '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
      className
    ),
  clock: (className = 'h-4 w-4') =>
    svg(
      '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
      className
    ),
  alertCircle: (className = 'h-4 w-4') =>
    svg(
      '<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>',
      className
    ),
  folderOpen: (className = 'h-4 w-4') =>
    svg(
      '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/>',
      className
    ),
  github: (className = 'h-4 w-4') =>
    svg(
      '<path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4"/><path d="M9 18c-4.51 2-5-2-7-2"/>',
      className
    ),
  play: (className = 'h-4 w-4') =>
    svg('<polygon points="6 3 20 12 6 21 6 3"/>', className),
  download: (className = 'h-4 w-4') =>
    svg(
      '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
      className
    ),
  link: (className = 'h-4 w-4') =>
    svg(
      '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
      className
    ),
  copy: (className = 'h-4 w-4') =>
    svg(
      '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
      className
    ),
  check: (className = 'h-4 w-4') =>
    svg('<path d="M20 6 9 17l-5-5"/>', className),
  scanText: (className = 'h-4 w-4') =>
    svg(
      '<path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><path d="M7 8h8"/><path d="M7 12h10"/><path d="M7 16h6"/>',
      className
    ),
  externalLink: (className = 'h-4 w-4') =>
    svg(
      '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
      className
    ),
  loader2: (className = 'h-4 w-4') =>
    svg('<path d="M21 12a9 9 0 1 1-6.219-8.56"/>', className),
  image: (className = 'h-4 w-4') =>
    svg(
      '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
      className
    ),
  video: (className = 'h-4 w-4') =>
    svg(
      '<path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
      className
    ),
  audio: (className = 'h-4 w-4') =>
    svg(
      '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
      className
    ),
  text: (className = 'h-4 w-4') =>
    svg(
      '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
      className
    ),
  code: (className = 'h-4 w-4') =>
    svg(
      '<path d="M10 12.5 8 15l2 2.5"/><path d="m14 12.5 2 2.5-2 2.5"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z"/>',
      className
    ),
  table: (className = 'h-4 w-4') =>
    svg(
      '<path d="M12 3v18"/><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/>',
      className
    ),
  archive: (className = 'h-4 w-4') =>
    svg(
      '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
      className
    ),
  file: (className = 'h-4 w-4') =>
    svg(
      '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
      className
    ),
}

const FILE_ICONS: Record<FileIconKey, (className?: string) => string> = {
  image: iconSvg.image,
  video: iconSvg.video,
  audio: iconSvg.audio,
  text: iconSvg.text,
  code: iconSvg.code,
  table: iconSvg.table,
  archive: iconSvg.archive,
  file: iconSvg.file,
}

/** Render the Lucide icon SVG matching a file's type. */
export function fileTypeIconSvg(
  file: FileTypeInput,
  className = 'h-5 w-5'
): string {
  return FILE_ICONS[fileIcon(file)](className)
}
