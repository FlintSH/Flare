import type { Prisma } from '@prisma/client'

import { filePasswordProblem } from '@/components/auth/file-password-problem'
import {
  type FileViewerFile,
  isCompactKind,
} from '@/components/file/viewer/types'
import {
  publicChipClassName,
  publicColumnClassName,
} from '@/components/shared/public-classes'
import { buttonVariants } from '@/components/ui/button-variants'

import { recordAudit, recordAuditRead } from '@/lib/audit'
import { getAccessSession } from '@/lib/auth'
import {
  getConfig,
  noteRequestConfigRevision,
  withConfigRevision,
} from '@/lib/config'
import { resolveShareStyle } from '@/lib/customization/defaults'
import type { AppearanceDocument, ShareStyle } from '@/lib/customization/schema'
import {
  FILE_PASSWORD_DESCRIPTION,
  FILE_PASSWORD_TITLE,
  showsShareFooter,
} from '@/lib/customization/sharing'
import type { PersonalEmbed } from '@/lib/embeds/defaults'
import { embedHeadHtml } from '@/lib/embeds/document'
import { embedFileFields, fileEmbed } from '@/lib/embeds/file-embed'
import { requestOrigin } from '@/lib/embeds/origin'
import { ownerEmbed } from '@/lib/embeds/owner'
import {
  checkPageAccess,
  countView,
  findShareFileWithViewCount,
} from '@/lib/files/delivery'
import {
  expiresSoon,
  expiryNotice,
  recordedExpiry,
} from '@/lib/files/expiry-notice'
import {
  type FileKind,
  fileKind,
  fileTypeDescription,
  isTextKind,
} from '@/lib/files/file-kind'
import {
  type FileUrls,
  VIDEO_POSTER_SIZE,
  fileUrls,
  thumbnailLoader,
} from '@/lib/files/urls'
import { readyVideoPoster } from '@/lib/files/video-poster'
import { sharedFolderBackLink } from '@/lib/folders/shared'
import {
  acceptsEncoding,
  gzipBytes,
  worthCompressing,
} from '@/lib/http/compression'
import { DOCUMENT_CACHE_CONTROL, htmlResponse } from '@/lib/http/document'
import { getStorageProvider } from '@/lib/storage'
import { cn, formatFileSize } from '@/lib/utils'

import { escapeAttr, escapeHtml } from './escape'
import { fileTypeIconSvg, icon } from './icons'
import {
  SHARE_ISLAND_OCR_EXPORT,
  getShareIslandAssets,
  getShareIslandEntryUrl,
} from './manifest'
import { renderNotFoundPage } from './not-found'
import { keepCompressedPage, reusedPage } from './page-reuse'
import {
  type PublicBackLinkTarget,
  renderDynamicBackground,
  renderFilePasswordForm,
  renderFooter,
  renderPublicBackLink,
  renderPublicHeader,
  renderPublicState,
} from './public-chrome'
import { renderZeroJsDocument } from './shell'

const sharedFileFields = {
  ...embedFileFields,
  path: true,
  uploadOptions: true,
  folderId: true,
  user: { select: { name: true, image: true, preferences: true } },
} satisfies Prisma.FileSelect

type SharedFileRow = Prisma.FileGetPayload<{ select: typeof sharedFileFields }>

export interface ShareIslandProps {
  file: FileViewerFile
  verifiedPassword?: string
}

const ISLAND_KINDS = new Set<FileKind>(['archive', 'csv', 'code', 'text'])

/** Link-preview crawlers get an embed from the same URL. */
const SHARE_PAGE_VARY = 'User-Agent'

/** Whether a file kind needs the React viewer; the others load no app code. */
function needsShareIsland(kind: FileKind): boolean {
  return ISLAND_KINDS.has(kind)
}

/**
 * Build the strictly allowlisted viewer payload for public share pages.
 * Never includes password hashes, owner IDs, storage paths, folder IDs,
 * upload profile IDs, or private uploader metadata.
 */
function buildShareViewerFile(
  file: Pick<
    SharedFileRow,
    'id' | 'name' | 'urlPath' | 'visibility' | 'mimeType' | 'size'
  >,
  appearance: AppearanceDocument
): FileViewerFile {
  const type = fileKind(file)
  return {
    id: file.id,
    name: appearance.sharing.showFilename ? file.name : 'Shared file',
    urlPath: file.urlPath,
    visibility: file.visibility,
    mimeType: file.mimeType,
    // Stored in megabytes. It only sizes a loading state, so a page that
    // hides the size doesn't send it either.
    ...(appearance.sharing.showSize && {
      size: Math.round(file.size * 1024 * 1024),
    }),
    ...type,
  }
}

function stageHeight(style: ShareStyle, showFooter: boolean): string {
  if (style === 'delivery') {
    return showFooter
      ? '[--stage-max:max(16rem,calc(100dvh-20rem))] sm:[--stage-max:max(18rem,calc(100dvh-21.5rem))]'
      : '[--stage-max:max(16rem,calc(100dvh-20rem))] sm:[--stage-max:max(18rem,calc(100dvh-15rem))]'
  }
  return showFooter
    ? '[--stage-max:max(16rem,calc(100dvh-17rem))] sm:[--stage-max:max(18rem,calc(100dvh-18.5rem))]'
    : '[--stage-max:max(16rem,calc(100dvh-17rem))] sm:[--stage-max:max(18rem,calc(100dvh-12rem))]'
}

const SHARE_META_CLASS = cn(
  'flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs tabular-nums text-muted-foreground'
)
const SHARE_META_COMPACT_CLASS = cn(
  'flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs tabular-nums text-muted-foreground',
  'justify-center'
)
const ACTION_PRIMARY_TOOLBAR_CLASS = cn(
  buttonVariants({ variant: 'default', size: 'sm' }),
  'h-9 min-w-0 flex-1 sm:h-8 sm:flex-none'
)
const ACTION_PRIMARY_COMPACT_CLASS = cn(
  buttonVariants({ variant: 'default', size: 'sm' }),
  'h-10 w-full'
)
const ACTION_SECONDARY_TOOLBAR_CLASS = cn(
  buttonVariants({ variant: 'outline', size: 'sm' }),
  'h-9 sm:h-8',
  'w-9 shrink-0 px-0 sm:w-8 lg:w-auto lg:px-3'
)
const ACTION_SECONDARY_COMPACT_CLASS = cn(
  buttonVariants({ variant: 'outline', size: 'sm' }),
  'h-9 sm:h-8',
  'w-full'
)
const ACTION_GROUP_TOOLBAR_CLASS = cn(
  'flex w-full gap-2',
  'items-center sm:w-auto'
)
const ACTION_GROUP_COMPACT_CLASS = cn('flex w-full gap-2', 'flex-col')
const PDF_CARD_BUTTON_CLASS = cn(
  buttonVariants({ variant: 'outline', size: 'sm' }),
  'mt-2'
)
const HEADING_COMPACT_CLASS = cn(
  'break-words font-semibold leading-snug tracking-tight [overflow-wrap:anywhere]',
  'text-balance text-lg'
)
const HEADING_FULL_CLASS = cn(
  'break-words font-semibold leading-snug tracking-tight [overflow-wrap:anywhere]',
  'line-clamp-2 text-base sm:text-lg'
)
const ICON_COMPACT_CLASS = cn(
  'flex shrink-0 items-center justify-center border bg-muted/30 text-foreground',
  'h-14 w-14 rounded-2xl'
)
const ICON_FULL_CLASS = cn(
  'flex shrink-0 items-center justify-center border bg-muted/30 text-foreground',
  'h-10 w-10 rounded-lg'
)
const CARD_SURFACE_CLASS =
  'rounded-2xl border border-border/60 bg-panel text-card-foreground shadow-sm'
const COMPACT_PANEL_MINIMAL_CLASS = cn(
  'flex min-w-0 flex-col items-center gap-5 text-center',
  'py-2'
)
const COMPACT_PANEL_SURFACE_CLASS = cn(
  CARD_SURFACE_CLASS,
  'flex min-w-0 flex-col items-center gap-5 text-center',
  'p-6 sm:p-8'
)
const FULL_PANEL_MINIMAL_CLASS = cn('min-w-0')
const FULL_PANEL_SURFACE_CLASS = cn(
  CARD_SURFACE_CLASS,
  'min-w-0',
  'overflow-hidden'
)
const HEADER_ROW_CLASSES: Record<ShareStyle, string> = {
  framed: cn('flex flex-col gap-3', 'border-b border-border/60 p-4 sm:px-5'),
  delivery: cn(
    'flex flex-col gap-3',
    'border-b border-border/60 p-4 sm:px-5',
    'sm:p-6'
  ),
  minimal: cn('flex flex-col gap-3', 'pb-4'),
}
const SHARE_MAIN_WITH_FOOTER_CLASS = cn(
  'relative z-10 flex min-w-0 flex-1 flex-col pt-5 sm:pt-6'
)
const SHARE_MAIN_NO_FOOTER_CLASS = cn(
  'relative z-10 flex min-w-0 flex-1 flex-col pt-5 sm:pt-6',
  'pb-5 sm:pb-6'
)
const SHARE_COLUMN_COMPACT_CLASS = cn(
  publicColumnClassName,
  'flex flex-1 flex-col',
  'justify-center'
)
const SHARE_COLUMN_FULL_CLASS = cn(
  publicColumnClassName,
  'flex flex-1 flex-col',
  'sm:justify-center'
)

function buildStageContainerClasses(style: ShareStyle) {
  const fullMaxWidth = style === 'delivery' ? 'max-w-7xl' : 'max-w-5xl'
  const make = (showFooter: boolean, compact: boolean) =>
    cn(
      'mx-auto flex w-full min-w-0 flex-col gap-3',
      stageHeight(style, showFooter),
      compact ? 'max-w-md' : fullMaxWidth
    )
  return {
    withFooter: { compact: make(true, true), full: make(true, false) },
    noFooter: { compact: make(false, true), full: make(false, false) },
  }
}

const STAGE_CONTAINER_CLASSES: Record<
  ShareStyle,
  ReturnType<typeof buildStageContainerClasses>
> = {
  framed: buildStageContainerClasses('framed'),
  delivery: buildStageContainerClasses('delivery'),
  minimal: buildStageContainerClasses('minimal'),
}

function embedCardUsesViews(
  sharing: AppearanceDocument['sharing'],
  personal: PersonalEmbed | null
): boolean {
  const own = sharing.personalEmbeds ? personal : null
  if (own?.design === 'custom') {
    return (
      own.siteName.includes('views') ||
      own.author.includes('views') ||
      own.title.includes('views') ||
      own.description.includes('views')
    )
  }
  return (
    sharing.siteNameTemplate.includes('views') ||
    sharing.authorTemplate.includes('views') ||
    sharing.titleTemplate.includes('views') ||
    sharing.descriptionTemplate.includes('views')
  )
}

function renderUploaderChip(uploader: {
  name: string
  image?: string
}): string {
  // Taken apart by character, where `charAt` returns half an emoji.
  const [first = '?'] = uploader.name
  const initial = escapeHtml(first)
  const initialClass =
    'h-full w-full items-center justify-center rounded-full bg-muted text-xs'
  // A display utility outranks the `hidden` attribute, so the initial behind
  // an avatar becomes a flex box only once the image fails and shows it.
  const avatarInner = uploader.image
    ? `<img src="${escapeAttr(uploader.image)}" alt="" class="aspect-square h-full w-full object-cover" onerror="this.hidden=true;this.nextElementSibling.hidden=false"><span hidden class="${initialClass} [&:not([hidden])]:flex">${initial}</span>`
    : `<span class="flex ${initialClass}">${initial}</span>`

  return `<div class="flex min-w-0 items-center gap-2">
<span class="shrink-0 text-sm text-muted-foreground max-[359px]:sr-only">Uploaded by</span>
<span class="relative flex h-7 w-7 shrink-0 overflow-hidden rounded-full">${avatarInner}</span>
<span class="min-w-0 max-w-40 truncate text-sm font-medium">${escapeHtml(uploader.name)}</span>
</div>`
}

function renderShareMeta({
  sharing,
  type,
  size,
  expiresAt,
  compact,
}: {
  sharing: AppearanceDocument['sharing']
  type: string
  size: string
  expiresAt: Date | null
  compact: boolean
}): string {
  const facts = [
    sharing.showFilename ? type : null,
    sharing.showSize ? size : null,
  ].filter((value): value is string => Boolean(value))

  const expiry =
    sharing.showExpiry && expiresAt ? expiryNotice(expiresAt) : null
  if (facts.length === 0 && !expiry) return ''

  const parts: string[] = []
  facts.forEach((fact, index) => {
    const sep = index > 0 ? '<span aria-hidden="true">·</span>' : ''
    parts.push(
      `<span class="inline-flex items-center gap-1.5">${sep}${escapeHtml(fact)}</span>`
    )
  })

  if (expiry && expiresAt) {
    const sep = facts.length > 0 ? '<span aria-hidden="true">·</span>' : ''
    const soonClass = expiresSoon(expiresAt) ? ' text-warning' : ''
    parts.push(
      `<span class="inline-flex items-center gap-1.5">${sep}<time datetime="${escapeAttr(expiresAt.toISOString())}" title="${escapeAttr(expiresAt.toUTCString())}" class="inline-flex items-center gap-1 font-medium${soonClass}">${icon('clock', 'h-3 w-3 shrink-0')}${escapeHtml(expiry)}</time></span>`
    )
  }

  return `<p class="${compact ? SHARE_META_COMPACT_CLASS : SHARE_META_CLASS}">${parts.join('')}</p>`
}

function renderSecondaryLabel(
  label: string,
  toolbar: boolean,
  hint?: string
): string {
  const labelHtml = toolbar
    ? `<span class="sr-only lg:not-sr-only" data-flare-label="">${escapeHtml(label)}</span>`
    : `<span data-flare-label="">${escapeHtml(label)}</span>`
  const hintHtml = hint
    ? `<span class="sr-only">${escapeHtml(hint)}</span>`
    : ''
  return `${labelHtml}${hintHtml}`
}

function renderFileActions({
  viewerFile,
  urls,
  showOcr,
  isTextBased,
  compact,
  islandEntryUrl,
}: {
  viewerFile: FileViewerFile
  urls: FileUrls
  showOcr: boolean
  isTextBased: boolean
  compact: boolean
  islandEntryUrl: string | null
}): string {
  const toolbar = !compact
  const primaryClass = toolbar
    ? ACTION_PRIMARY_TOOLBAR_CLASS
    : ACTION_PRIMARY_COMPACT_CLASS
  const secondaryClass = toolbar
    ? ACTION_SECONDARY_TOOLBAR_CLASS
    : ACTION_SECONDARY_COMPACT_CLASS

  const buttons: string[] = []

  // Copy link
  buttons.push(
    `<button type="button" data-flare-control="" data-flare-action="copy-link" data-url="${escapeAttr(urls.page)}" aria-live="polite" title="Copy link" class="${secondaryClass}">${icon('link')}${renderSecondaryLabel('Copy link', toolbar)}</button>`
  )

  // Copy text (text/code/csv files)
  if (isTextBased) {
    buttons.push(
      `<button type="button" data-flare-control="" data-flare-action="copy-text" data-url="${escapeAttr(urls.content)}" aria-live="polite" title="Copy text" class="${secondaryClass}">${icon('copy')}${renderSecondaryLabel('Copy text', toolbar)}</button>`
    )
  }

  // Extract text (OCR on images; loads share-island only on click)
  if (showOcr) {
    buttons.push(
      `<button type="button" data-flare-control="" data-flare-action="ocr" data-ocr-url="${escapeAttr(urls.ocr)}" data-ocr-name="${escapeAttr(viewerFile.name)}"${islandEntryUrl ? ` data-island-src="${escapeAttr(islandEntryUrl)}"` : ''} title="Extract text" class="${secondaryClass}">${icon('scanText')}${renderSecondaryLabel('Extract text', toolbar)}</button>`
    )
  }

  // Open original
  buttons.push(
    `<a href="${escapeAttr(urls.raw)}" target="_blank" rel="noopener noreferrer" data-flare-control="" title="Open original" class="${secondaryClass}">${icon('externalLink')}${renderSecondaryLabel('Open original', toolbar, ' in a new tab')}</a>`
  )

  return `<div class="${toolbar ? ACTION_GROUP_TOOLBAR_CLASS : ACTION_GROUP_COMPACT_CLASS}" role="group" aria-label="File actions">
<a href="${escapeAttr(urls.download)}" download="${escapeAttr(viewerFile.name)}" data-flare-control="" class="${primaryClass}">${icon('download')}Download</a>
<div class="${toolbar ? 'contents' : 'grid grid-cols-2 gap-2'}">
${buttons.join('\n')}
</div>
</div>`
}

/**
 * The compact card a PDF share page shows when the browser can't display the
 * PDF inside the page.
 */
function renderPdfCard(href: string): string {
  // Outline, so Download stays the page's one filled button.
  return `<div class="w-full p-4 sm:p-5" data-flare-pdf-card="">
<div class="flex w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed bg-muted px-6 py-10 text-center dark:bg-muted/30">
${icon('text', 'mb-1 h-5 w-5 text-muted-foreground')}
<h2 class="text-balance text-sm font-semibold">Open this PDF in a new tab</h2>
<a href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer" data-flare-control="" class="${PDF_CARD_BUTTON_CLASS}">${icon('externalLink')}Open PDF<span class="sr-only"> in a new tab</span></a>
</div>
</div>`
}

/**
 * A browser without a PDF viewer, such as Chrome on Android or a desktop
 * browser with its viewer turned off, reports `navigator.pdfViewerEnabled ===
 * false`. The card then replaces the frame, which would otherwise hold it in
 * the middle of an empty stage. A browser that doesn't report it keeps the
 * frame.
 */
const PDF_CARD_SCRIPT =
  "<script>(function(){var s=document.getElementById('flare-pdf-stage');if(!s||navigator.pdfViewerEnabled!==false)return;var c=s.querySelector('[data-flare-pdf-card]');if(c)s.replaceWith(c);})();</script>"

/**
 * Draws the checkerboard behind a see-through picture, once it is decoded: a
 * board drawn earlier shows behind every picture that is still loading. Share
 * pages load no app code, so this repeats components/file/checker-tone.ts; a
 * test holds the two to the same answers. Without JavaScript, or when the
 * pixels can't be read, the theme's board stays.
 */
const PICTURE_BOARD_SCRIPT = `<script>(function(){
var i=document.getElementById('flare-share-picture');if(!i||!i.decode)return;
var c=i.classList;c.remove('bg-checker');
i.decode().then(function(){
var n=48,clear=0,inside=0,holes=0,weight=0,light=0,d;
try{var v=document.createElement('canvas');v.width=v.height=n;
var x=v.getContext('2d',{willReadFrequently:true});x.drawImage(i,0,0,n,n);
d=x.getImageData(0,0,n,n).data;}catch(e){c.add('bg-checker');return;}
for(var p=0;p<n*n;p++){var o=p*4,a=d[o+3]/255,h=p%n,r=(p-h)/n;
if(a<0.95)clear++;
if(h>6&&r>6&&h<41&&r<41){inside++;if(a<0.5)holes++;}
weight+=a;light+=a*(0.2126*d[o]+0.7152*d[o+1]+0.0722*d[o+2])/255;}
if(!clear)return;
if(!weight||holes/inside<0.1){c.remove('ring-1');return;}
c.add('bg-checker',light/weight>0.6?'checker-dark':'checker-light');
},function(){});
})();</script>`

function renderViewerBody({
  viewerFile,
  urls,
  signedStorage,
  providedPassword,
  imageFit = 'contain',
}: {
  viewerFile: FileViewerFile
  urls: FileUrls
  signedStorage: boolean
  providedPassword?: string
  imageFit?: 'contain' | 'cover'
}): string {
  switch (viewerFile.kind) {
    case 'image': {
      const cover = imageFit === 'cover'
      const imgClass = cover
        ? 'block h-[min(60vh,var(--stage-max,60vh))] w-full object-cover bg-checker'
        : 'block max-h-[var(--stage-max,60vh)] max-w-full w-auto object-contain bg-checker ring-1 ring-foreground/10'
      const stageClass = cover
        ? 'relative flex w-full items-center justify-center overflow-hidden bg-muted/60 dark:bg-muted/30'
        : 'relative flex w-full items-center justify-center overflow-hidden bg-muted/60 dark:bg-muted/30 sm:min-h-56'
      return `<div class="${stageClass}">
<img src="${escapeAttr(urls.content)}" alt="${escapeAttr(viewerFile.name)}" id="flare-share-picture" decoding="async" class="${imgClass}">
</div>
${PICTURE_BOARD_SCRIPT}`
    }

    case 'video': {
      const videoSrc = signedStorage ? urls.media : urls.content
      const poster = thumbnailLoader({
        src: urls.thumbnail,
        width: VIDEO_POSTER_SIZE,
      })
      return `<div class="relative flex w-full items-center justify-center overflow-hidden bg-black">
<video controls playsinline preload="metadata" poster="${escapeAttr(poster)}" src="${escapeAttr(videoSrc)}" aria-label="${escapeAttr(viewerFile.name)} video player" class="block max-h-[var(--stage-max,60vh)] w-full object-contain"></video>
</div>`
    }

    case 'audio':
      return `<audio controls preload="metadata" src="${escapeAttr(urls.content)}" aria-label="${escapeAttr(viewerFile.name)} audio player" class="w-full"></audio>`

    case 'pdf':
      // Without JavaScript the object still shows the card when it can't show
      // the PDF, inside a frame the stage's height; the script right after the
      // stage swaps the frame for the card.
      return `<div id="flare-pdf-stage" class="relative w-full h-[var(--stage-max,70vh)] min-h-80">
<object data="${escapeAttr(urls.content)}#navpanes=0&amp;view=FitH" type="application/pdf" aria-label="${escapeAttr(viewerFile.name)} document preview" class="relative block h-full w-full">
<div class="flex h-full w-full items-center justify-center">
${renderPdfCard(urls.content)}
</div>
</object>
</div>
${PDF_CARD_SCRIPT}`

    case 'unsupported-archive':
      return '<p class="mx-auto max-w-xs text-pretty text-sm leading-relaxed text-muted-foreground">Flare previews ZIP, TAR, TAR.GZ (TGZ) and GZIP. Download this one to open it on your device.</p>'

    case 'archive':
    case 'csv':
    case 'code':
    case 'text': {
      const islandProps: ShareIslandProps = {
        file: viewerFile,
        ...(providedPassword !== undefined && {
          verifiedPassword: providedPassword,
        }),
      }
      const loadingLabel =
        viewerFile.kind === 'archive'
          ? 'Loading archive…'
          : viewerFile.kind === 'csv'
            ? 'Loading spreadsheet…'
            : 'Loading file content…'
      return `<div id="flare-share-island" data-props="${escapeAttr(JSON.stringify(islandProps))}">
<div class="relative flex min-h-24 w-full items-center justify-center overflow-hidden p-6 bg-muted/60 dark:bg-muted/30 max-h-[var(--stage-max,60vh)]" role="status">
<div class="absolute inset-0 animate-pulse bg-muted/50 dark:bg-muted/40" aria-hidden="true"></div>
<p class="relative inline-flex items-center gap-2.5 rounded-full border border-border/60 bg-panel px-3.5 py-2 text-xs font-medium text-muted-foreground shadow-sm">${icon('loader2', 'h-3.5 w-3.5 shrink-0 animate-spin')}${escapeHtml(loadingLabel)}</p>
</div>
</div>`
    }

    default:
      return '<p class="mx-auto max-w-xs text-pretty text-sm leading-relaxed text-muted-foreground">This file type can’t be previewed here. Download it to open it on your device.</p>'
  }
}

/** The click handlers for the buttons this file type has. */
function renderShareActionsScript({
  showOcr,
  isTextBased,
}: {
  showOcr: boolean
  isTextBased: boolean
}): string {
  const decodeFn = isTextBased
    ? "var decode=function(buf){var u=new Uint8Array(buf);var enc='utf-8';if(u.length>=2&&u[0]===0xff&&u[1]===0xfe)enc='utf-16le';else if(u.length>=2&&u[0]===0xfe&&u[1]===0xff)enc='utf-16be';return new TextDecoder(enc).decode(u);};\n"
    : ''
  const copyTextBranch = isTextBased
    ? "}else if(a==='copy-text'&&b.dataset.url){\nb.disabled=true;setLabel(b,'Copying\\u2026');\nfetch(b.dataset.url).then(function(r){if(!r.ok)throw 0;return r.arrayBuffer();}).then(function(buf){return navigator.clipboard.writeText(decode(buf));}).then(function(){setLabel(b,'Text copied');resetLater(b,'Copy text');},function(){setLabel(b,'Copy text');}).finally(function(){b.disabled=false;});\n"
    : ''
  // A missing export throws, so a broken island shows up in the console
  // instead of a button that quietly does nothing.
  const ocrBranch = showOcr
    ? "}else if(a==='ocr'&&b.dataset.ocrUrl){\nvar src=b.dataset.islandSrc;if(!src)return;\nb.disabled=true;setLabel(b,'Reading image\\u2026');\nimport(src).then(function(m){return m." +
      SHARE_ISLAND_OCR_EXPORT +
      "({url:b.dataset.ocrUrl,filename:b.dataset.ocrName||''});}).catch(function(e){console.error(e);}).finally(function(){b.disabled=false;setLabel(b,'Extract text');});\n"
    : ''

  return `<script>(function(){
var setLabel=function(b,t){var l=b.querySelector('[data-flare-label]');if(l)l.textContent=t;b.setAttribute('title',t);};
var resetLater=function(b,orig){clearTimeout(b._ft);b._ft=setTimeout(function(){setLabel(b,orig);},2500);};
${decodeFn}document.addEventListener('click',function(e){
var b=e.target&&e.target.closest?e.target.closest('[data-flare-action]'):null;
if(!b)return;
var a=b.dataset.flareAction;
if(a==='copy-link'&&b.dataset.url){
var href=new URL(b.dataset.url,location.origin).href;
navigator.clipboard&&navigator.clipboard.writeText(href).then(function(){setLabel(b,'Link copied');resetLater(b,'Copy link');},function(){});
${copyTextBranch}${ocrBranch}}
});
})();</script>`
}

function renderShareLayout({
  appearance,
  style,
  file,
  filename,
  type,
  size,
  expiresAt,
  uploader,
  compact,
  showFooter,
  backLink,
  actionsHtml,
  viewerHtml,
}: {
  appearance: AppearanceDocument
  style: ShareStyle
  file: { name: string; mimeType: string }
  filename: string
  type: string
  size: string
  expiresAt: Date | null
  uploader: { name: string; image?: string }
  compact: boolean
  showFooter: boolean
  backLink: PublicBackLinkTarget | null
  actionsHtml: string
  viewerHtml: string
}): string {
  const { sharing } = appearance
  const title = sharing.showFilename ? filename : type
  const delivery = style === 'delivery'
  const minimal = style === 'minimal'

  const headingHtml = `<h1 class="${compact ? HEADING_COMPACT_CLASS : HEADING_FULL_CLASS}"${compact ? '' : ` title="${escapeAttr(title)}"`}>${escapeHtml(title)}</h1>`

  const metaHtml = renderShareMeta({
    sharing,
    type,
    size,
    expiresAt,
    compact,
  })

  const iconHtml = `<div class="${compact ? ICON_COMPACT_CLASS : ICON_FULL_CLASS}">${fileTypeIconSvg(file, compact ? 'h-6 w-6' : 'h-5 w-5')}</div>`

  const authorHtml = sharing.showUploader ? renderUploaderChip(uploader) : ''
  const eyebrowHtml = delivery
    ? '<p class="text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground">A file for you</p>'
    : ''

  let panelHtml: string
  if (compact) {
    const wrapperClass = minimal
      ? COMPACT_PANEL_MINIMAL_CLASS
      : COMPACT_PANEL_SURFACE_CLASS
    panelHtml = `<div class="${wrapperClass}"${minimal ? '' : ' data-flare-surface=""'}>
${eyebrowHtml}
${iconHtml}
<div class="min-w-0 max-w-full space-y-1.5">
${headingHtml}
${metaHtml}
</div>
${delivery ? authorHtml : ''}
<div class="w-full min-w-0">${viewerHtml}</div>
${actionsHtml}
</div>`
  } else {
    const wrapperClass = minimal
      ? FULL_PANEL_MINIMAL_CLASS
      : FULL_PANEL_SURFACE_CLASS
    const headerRowClass = HEADER_ROW_CLASSES[style]
    const stageWrapClass = minimal
      ? 'overflow-hidden rounded-2xl border border-border/60 bg-panel shadow-sm'
      : ''

    panelHtml = `<div class="${wrapperClass}"${minimal ? '' : ' data-flare-surface=""'}>
<div class="${headerRowClass}">
${delivery ? `<div class="flex flex-wrap items-center justify-between gap-x-5 gap-y-2">${eyebrowHtml}${authorHtml}</div>` : ''}
<div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-4">
<div class="flex min-w-0 flex-1 items-center gap-3">
${iconHtml}
<div class="min-w-0 flex-1 space-y-0.5">
${headingHtml}
${metaHtml}
</div>
</div>
<div class="shrink-0">${actionsHtml}</div>
</div>
</div>
<div${stageWrapClass ? ` class="${stageWrapClass}"` : ''}${minimal ? ' data-flare-surface=""' : ''}>
${viewerHtml}
</div>
</div>`
  }

  const headerTrailing =
    !delivery && authorHtml
      ? `<div class="${publicChipClassName}">${authorHtml}</div>`
      : ''
  const stageContainerClass =
    STAGE_CONTAINER_CLASSES[style][showFooter ? 'withFooter' : 'noFooter'][
      compact ? 'compact' : 'full'
    ]

  return `<div class="relative isolate flex min-h-dvh min-w-0 flex-col" data-share-style="${escapeAttr(style)}">
${renderDynamicBackground(appearance)}
${renderPublicHeader(appearance, headerTrailing)}
<main class="${showFooter ? SHARE_MAIN_WITH_FOOTER_CLASS : SHARE_MAIN_NO_FOOTER_CLASS}">
<div class="${compact ? SHARE_COLUMN_COMPACT_CLASS : SHARE_COLUMN_FULL_CLASS}">
<div class="${stageContainerClass}">
${backLink ? renderPublicBackLink(backLink) : ''}
${panelHtml}
</div>
</div>
</main>
${showFooter ? renderFooter(appearance) : ''}
</div>`
}

/**
 * Render a file's share page (`/[userUrlId]/[filename]`). It loads the share
 * island only for the `archive`, `csv`, `code` and `text` viewers, or when the
 * visitor clicks **Extract text** on an image.
 */
export async function renderFileSharePage(
  request: Request,
  params: { userUrlId: string; filename: string }
): Promise<Response> {
  const { userUrlId, filename } = params
  // URLSearchParams.get() returns the first value when `password` is repeated.
  const providedPassword = request.url.includes('?')
    ? (new URL(request.url).searchParams.get('password') ?? undefined)
    : undefined

  // HEAD asks for the headers alone, so nobody sees the file.
  const counts = request.method !== 'HEAD'
  const { file, configRev, viewCounted } = await findShareFileWithViewCount(
    { userUrlId, filename },
    sharedFileFields,
    counts
  )
  if (configRev !== undefined) noteRequestConfigRevision(configRev)
  const config = await withConfigRevision(configRev, getConfig)

  if (!file) {
    // A private file reads the session too, so this answer takes as long.
    await getAccessSession()
    return renderNotFoundPage()
  }

  const appearance = config.settings.customization.published
  const showFooter = showsShareFooter(
    appearance,
    config.settings.general.credits.showFooter
  )

  const { session, access } = await checkPageAccess(
    file,
    providedPassword,
    request.headers
  )

  // A missing file writes no event, so waiting for a private one's would tell
  // the two apart.
  const hidden = !access.allowed && access.reason === 'private'
  await (access.allowed || hidden ? recordAuditRead : recordAudit)({
    action: 'file.view',
    category: 'files',
    outcome: access.allowed ? 'success' : 'denied',
    actorId: session?.user?.id,
    actorName: session?.user?.name || 'Anonymous',
    targetType: 'file',
    targetId: file.id,
    targetName: file.name,
    route: '/[userUrlId]/[filename]',
    method: 'GET',
    details: access.allowed ? {} : { reason: access.reason },
  })

  if (hidden) {
    return renderNotFoundPage()
  }

  const origin = requestOrigin(request.headers)

  if (!access.allowed) {
    const embed = fileEmbed({
      file,
      ownerId: userUrlId,
      personal: null,
      access,
      password: providedPassword,
      origin,
      appearance,
      signedStorage: false,
      videoFrame: null,
      crawler: null,
    })
    const embedHead =
      embed.kind === 'document'
        ? embedHeadHtml(embed.document, { visitor: true })
        : ''

    const promptBody = renderPublicState({
      appearance,
      iconHtml: icon('lock', 'h-6 w-6'),
      title: FILE_PASSWORD_TITLE,
      description: FILE_PASSWORD_DESCRIPTION,
      showFooter,
      bodyHtml: renderFilePasswordForm(
        fileUrls(file).page,
        filePasswordProblem(access)
      ),
    })

    const html = renderZeroJsDocument({
      config,
      headExtra: embedHead,
      bodyHtml: `<div class="flex-1">${promptBody}</div>`,
    })

    return htmlResponse(html, { headers: { Vary: SHARE_PAGE_VARY } })
  }

  // The page repeats a password only when it opened the file. One sent for a
  // file without any, or by its owner, was never checked.
  const password =
    file.password && !access.isOwner && !access.canModerate
      ? providedPassword
      : undefined

  // Only a visitor who may see the file adds a view; refusals never count.
  // Start counting immediately if not already counted in the lookup query.
  const counted = viewCounted || !counts ? null : countView(file.id)

  const type = fileKind(file)
  const referer = request.headers.get('referer')
  const needsVideo = type.kind === 'video'
  const needsPersonal = appearance.sharing.personalEmbeds
  const needsBackLink = Boolean(
    referer && file.folderId && file.visibility === 'PUBLIC'
  )

  let signedStorage = false
  let videoFrame: Awaited<ReturnType<typeof readyVideoPoster>> = null
  let personal: PersonalEmbed | null = null
  let backLink: PublicBackLinkTarget | null = null

  if (needsVideo || needsPersonal || needsBackLink) {
    const [storage, resolvedVideo, resolvedPersonal, resolvedBackLink] =
      await Promise.all([
        getStorageProvider(config).catch(() => null),
        // The page never waits for ffmpeg: it names a frame made before, and
        // otherwise starts one for its player.
        needsVideo ? readyVideoPoster(file) : null,
        needsPersonal
          ? ownerEmbed(file, appearance.sharing).catch(() => null)
          : null,
        needsBackLink ? sharedFolderBackLink(file, referer!) : null,
      ])
    signedStorage = storage?.kind === 's3'
    videoFrame = resolvedVideo
    personal = resolvedPersonal
    backLink = resolvedBackLink
  } else {
    const storage = await getStorageProvider(config).catch(() => null)
    signedStorage = storage?.kind === 's3'
  }

  // This request passed the access check and is being counted. A public page
  // that would come out the same as last time is sent again before rendering
  // embeds or markup. Everything drawn below that isn't in the settings must
  // be in this key.
  const expiresAt = recordedExpiry(file.uploadOptions)
  const key =
    request.method === 'GET' &&
    file.visibility === 'PUBLIC' &&
    !file.password &&
    providedPassword === undefined &&
    acceptsEncoding(request.headers.get('accept-encoding'), 'gzip')
      ? `${origin}\0${userUrlId}\0${file.id}\0${file.name}\0${file.urlPath}\0${file.mimeType}\0${file.size}\0${file.uploadedAt.getTime()}\0${file.uploadOptions ? JSON.stringify(file.uploadOptions) : ''}\0${file.folderId ?? ''}\0${file.user.name ?? ''}\0${file.user.image ?? ''}\0${personal ? JSON.stringify(personal) : ''}\0${embedCardUsesViews(appearance.sharing, personal) ? file.views : 0}\0${signedStorage ? 1 : 0}\0${videoFrame ? `${videoFrame.width}x${videoFrame.height}` : ''}\0${backLink ? JSON.stringify(backLink) : ''}\0${expiresAt ? `${expiryNotice(expiresAt)}\0${expiresSoon(expiresAt) ? 1 : 0}` : ''}`
      : null
  const reused = key ? reusedPage(config, key) : null
  if (reused) {
    if (counted) await counted
    return reused
  }

  const embed = fileEmbed({
    file,
    ownerId: userUrlId,
    personal,
    access,
    password,
    origin,
    appearance,
    signedStorage,
    videoFrame,
    crawler: null,
  })
  const embedHead =
    embed.kind === 'document'
      ? embedHeadHtml(embed.document, { visitor: true })
      : ''

  const compact = isCompactKind(type.kind)
  const viewerFile = buildShareViewerFile(file, appearance)
  const urls = fileUrls(
    { id: viewerFile.id, urlPath: viewerFile.urlPath },
    { password }
  )

  const requiresIsland = needsShareIsland(type.kind)
  const islandAssets = requiresIsland ? getShareIslandAssets() : null
  const islandEntryUrl = type.kind === 'image' ? getShareIslandEntryUrl() : null

  const actionsHtml = renderFileActions({
    viewerFile,
    urls,
    showOcr: type.kind === 'image',
    isTextBased: isTextKind(type.kind),
    compact,
    islandEntryUrl,
  })

  const viewerHtml = renderViewerBody({
    viewerFile,
    urls,
    signedStorage,
    providedPassword: password,
    imageFit: appearance.sharing.imageFit,
  })

  const shareBody = renderShareLayout({
    appearance,
    style: resolveShareStyle(
      file.uploadOptions,
      appearance.sharing.defaultStyle
    ),
    file: { name: file.name, mimeType: file.mimeType },
    filename: file.name,
    type: fileTypeDescription(file),
    size: formatFileSize(file.size),
    expiresAt,
    uploader: {
      name: file.user.name || 'Anonymous',
      image: file.user.image || undefined,
    },
    compact,
    showFooter,
    backLink,
    actionsHtml,
    viewerHtml,
  })

  const actionsScript = renderShareActionsScript({
    showOcr: type.kind === 'image',
    isTextBased: isTextKind(type.kind),
  })

  const html = renderZeroJsDocument({
    config,
    // A private file has no preview to take its title from.
    title: embedHead ? undefined : viewerFile.name,
    headExtra: embedHead,
    bodyHtml: `<div class="flex-1">${shareBody}</div>\n${actionsScript}`,
    extraStylesheets: islandAssets?.stylesheets,
    extraModulePreloads: islandAssets?.modulePreloads,
    extraScripts: islandAssets?.scripts,
    includeDevRefresh: requiresIsland,
  })

  // The back link above depends on the Referer for a file in a folder.
  const vary = file.folderId ? `${SHARE_PAGE_VARY}, Referer` : SHARE_PAGE_VARY
  if (!key) {
    const response = htmlResponse(html, { headers: { Vary: vary } })
    if (counted) await counted
    return response
  }

  const raw = Buffer.from(html, 'utf8')
  const headers = new Headers({
    Vary: `${vary}, Accept-Encoding`,
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': DOCUMENT_CACHE_CONTROL,
    'Content-Length': String(raw.byteLength),
  })
  if (!worthCompressing(raw.byteLength)) {
    if (counted) await counted
    return new Response(raw, { headers })
  }
  const gzipped = await gzipBytes(raw)
  headers.set('Content-Encoding', 'gzip')
  headers.set('Content-Length', String(gzipped.byteLength))
  if (counted) await counted
  return keepCompressedPage(config, key, gzipped, headers)
}
