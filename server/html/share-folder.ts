import {
  FILE_PASSWORD_DESCRIPTION,
  FILE_PASSWORD_TITLE,
  filePasswordProblem,
} from '@/components/auth/file-password-problem'
import { buttonVariants } from '@/components/ui/button-variants'

import { getConfig } from '@/lib/config'
import { showsShareFooter } from '@/lib/customization/sharing'
import { checkPageAccess, findFile } from '@/lib/files/delivery'
import { fileTypeDescription } from '@/lib/files/file-kind'
import {
  fileUrls,
  sharedFolderFileUrl,
  sharedFolderUrl,
  thumbnailLoader,
  withPassword,
} from '@/lib/files/urls'
import { getSharedFolder } from '@/lib/folders/shared'
import { cn, formatFileSize } from '@/lib/utils'

import { escapeAttr, escapeHtml } from './escape'
import { fileTypeIconSvg, iconSvg } from './icons'
import { renderNotFoundPage } from './not-found'
import {
  pagePanelClassName,
  publicColumnClassName,
  renderDynamicBackground,
  renderFilePasswordForm,
  renderFooter,
  renderPublicHeader,
  renderPublicState,
} from './public-chrome'
import { normalizeShellConfig, renderZeroJsDocument } from './shell'

const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{20,100}$/
const TILE_THUMBNAIL_WIDTHS = [256, 384, 640, 750, 828, 1080] as const

const SHARED_FOLDER_HEAD_EXTRA = [
  '<meta name="robots" content="noindex, nofollow">',
  '<meta name="referrer" content="same-origin">',
].join('\n')

function renderVideoBadge(): string {
  return `<span aria-hidden="true" class="pointer-events-none absolute inset-0 m-auto flex h-11 w-11 items-center justify-center rounded-full bg-black/55 text-white shadow-sm ring-1 ring-white/15 backdrop-blur-sm">${iconSvg.play('ml-0.5 h-5 w-5 fill-current')}</span>`
}

/**
 * The file-type icon waits behind the thumbnail and shows only if it fails to
 * load. A display utility outranks the `hidden` attribute, so the icon's box
 * becomes flex only once it's shown.
 */
function renderTileThumbnail(
  src: string,
  video: boolean,
  fallbackIconHtml: string
): string {
  const defaultSrc = thumbnailLoader({ src, width: 640 })
  const srcSet = TILE_THUMBNAIL_WIDTHS.map(
    (width) => `${thumbnailLoader({ src, width })} ${width}w`
  ).join(', ')
  return `<img src="${escapeAttr(defaultSrc)}" srcset="${escapeAttr(srcSet)}" sizes="(min-width: 1024px) 40vw, (min-width: 768px) 50vw, (min-width: 480px) 75vw, 100vw" alt="" loading="lazy" decoding="async" class="absolute inset-0 h-full w-full object-cover" onerror="this.hidden=true;if(this.nextElementSibling)this.nextElementSibling.hidden=false"><span hidden class="items-center justify-center [&:not([hidden])]:flex">${fallbackIconHtml}</span>${video ? renderVideoBadge() : ''}`
}

/**
 * Render Flare's 100% Zero-JS shared folder page (`/s/folders/[token]`).
 */
export async function renderSharedFolderPage(
  request: Request,
  params: { token: string }
): Promise<Response> {
  const { token } = params
  const pageParam = new URL(request.url).searchParams.get('page')
  const requestedPage = pageParam ? Number(pageParam) : 1
  if (
    !Number.isSafeInteger(requestedPage) ||
    requestedPage < 1 ||
    requestedPage > 100000
  ) {
    return renderNotFoundPage()
  }

  const folder = await getSharedFolder(token, requestedPage)
  if (!folder || (folder.page > 1 && folder.page > folder.pageCount)) {
    return renderNotFoundPage()
  }

  const config = normalizeShellConfig(await getConfig())
  const appearance = config.settings.customization.published
  const { sharing } = appearance
  const showFooter = showsShareFooter(
    appearance,
    config.settings.general.credits.showFooter
  )

  const iconClassName =
    'h-8 w-8 text-muted-foreground min-[480px]:h-10 min-[480px]:w-10'

  const filesHtml = folder.files.length
    ? `<ul class="grid grid-cols-1 gap-4 p-6 min-[480px]:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
${folder.files
  .map((file) => {
    const image = file.thumbnail
    const iconHtml = fileTypeIconSvg(
      { name: file.name, mimeType: file.mimeType ?? '' },
      iconClassName
    )
    const facts = [
      file.mimeType !== null
        ? fileTypeDescription({ name: file.name, mimeType: file.mimeType })
        : null,
      sharing.showSize && file.size !== null ? formatFileSize(file.size) : null,
    ].filter((value): value is string => Boolean(value))

    const previewBoxClass = cn(
      'relative flex items-center justify-center overflow-hidden border-b',
      image
        ? 'aspect-[4/3] bg-muted/50'
        : 'h-24 bg-muted min-[480px]:aspect-[4/3] min-[480px]:h-auto dark:bg-muted/80'
    )

    const previewInner = image
      ? renderTileThumbnail(image.url, image.video, iconHtml)
      : file.hasPassword
        ? iconSvg.lock(iconClassName)
        : iconHtml

    const tileName =
      sharing.showFilename || file.hasPassword ? file.name : 'Shared file'
    const titleAttr = sharing.showFilename
      ? ` title="${escapeAttr(file.name)}"`
      : ''

    const subtitleHtml = file.hasPassword
      ? `${iconSvg.lock('h-3 w-3')}Password required`
      : `<span class="truncate">${escapeHtml(facts.join(' · '))}</span>`

    return `<li class="min-w-0">
<a href="${escapeAttr(file.href)}" class="group flex h-full flex-col overflow-hidden rounded-xl border bg-muted/30 transition-colors hover:border-primary/40 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
<div class="${previewBoxClass}">${previewInner}</div>
<div class="space-y-1.5 p-3.5">
<h2 class="truncate text-sm font-semibold"${titleAttr}>${escapeHtml(tileName)}</h2>
<p class="flex items-center gap-1.5 text-xs text-muted-foreground">${subtitleHtml}${iconSvg.arrowRight('ml-auto h-4 w-4 shrink-0 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground')}</p>
</div>
</a>
</li>`
  })
  .join('\n')}
</ul>`
    : `<div class="px-6 py-20 text-center">
${iconSvg.folderOpen('mx-auto mb-4 h-10 w-10 text-muted-foreground')}
<h2 class="font-medium">No shared files yet</h2>
</div>`

  const navBtnClass = buttonVariants({ variant: 'outline', size: 'sm' })
  const paginationHtml =
    folder.pageCount > 1
      ? `<nav aria-label="Shared folder pages" class="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 px-6 py-4">
<p class="text-sm tabular-nums text-muted-foreground">Page ${escapeHtml(folder.page.toLocaleString('en-US'))} of ${escapeHtml(folder.pageCount.toLocaleString('en-US'))}</p>
<div class="flex gap-2">
${folder.page > 1 ? `<a href="?page=${folder.page - 1}" data-flare-control="" class="${navBtnClass}">${iconSvg.arrowLeft()}Previous</a>` : ''}
${folder.page < folder.pageCount ? `<a href="?page=${folder.page + 1}" data-flare-control="" class="${navBtnClass}">Next${iconSvg.arrowRight()}</a>` : ''}
</div>
</nav>`
      : ''

  const bodyHtml = `<div class="relative isolate flex min-h-dvh min-w-0 flex-col">
${renderDynamicBackground(appearance)}
${renderPublicHeader(appearance)}
<main class="${cn('relative z-10 flex flex-1 flex-col pt-5 sm:pt-6', !showFooter && 'pb-5 sm:pb-6')}">
<div class="${cn(publicColumnClassName, 'flex flex-1 flex-col sm:justify-center')}">
<section class="${cn(pagePanelClassName, 'overflow-hidden p-0 sm:p-0')}" data-flare-surface="">
<div class="flex items-start gap-4 border-b border-border/60 p-6 sm:gap-5">
<div class="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border bg-muted/30 text-foreground sm:h-14 sm:w-14">
${iconSvg.folderOpen('h-6 w-6 sm:h-7 sm:w-7')}
</div>
<div class="min-w-0 space-y-1.5">
<p class="text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground">Shared folder</p>
<h1 class="break-words text-2xl font-semibold tracking-tight [overflow-wrap:anywhere]">${escapeHtml(folder.name)}</h1>
<p class="text-sm tabular-nums text-muted-foreground">${escapeHtml(folder.total.toLocaleString('en-US'))} ${folder.total === 1 ? 'file' : 'files'}</p>
</div>
</div>
${filesHtml}
${paginationHtml}
</section>
</div>
</main>
${showFooter ? renderFooter(appearance) : ''}
</div>`

  const html = renderZeroJsDocument({
    config,
    title: 'Shared folder',
    description: 'Files shared with you in one place.',
    headExtra: SHARED_FOLDER_HEAD_EXTRA,
    bodyHtml: `<div class="flex-1">${bodyHtml}</div>`,
  })

  return new Response(html, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  })
}

/**
 * Render Flare's 100% Zero-JS protected shared-folder file prompt or redirect
 * (`/s/folders/[token]/files/[fileId]`).
 */
export async function renderSharedFolderFilePage(
  request: Request,
  params: { token: string; fileId: string }
): Promise<Response> {
  const { token, fileId } = params
  const passwords = new URL(request.url).searchParams.getAll('password')
  if (!SHARE_TOKEN_RE.test(token) || passwords.length > 1) {
    return renderNotFoundPage()
  }
  const providedPassword = passwords[0]

  // Looked up again on every request, including password submissions, so an
  // old tile can't grant access after a move or revoke.
  const file = await findFile(
    { id: fileId, sharedFolder: token },
    {
      id: true,
      userId: true,
      visibility: true,
      password: true,
      urlPath: true,
      folder: { select: { name: true } },
    }
  )
  if (!file) {
    return renderNotFoundPage()
  }

  const { access } = await checkPageAccess(
    file,
    providedPassword,
    request.headers
  )
  if (access.allowed) {
    // Only reveal the canonical filename after access succeeds. The viewer
    // independently applies file access checks again at the destination.
    return new Response(null, {
      status: 307,
      headers: {
        Location: withPassword(fileUrls(file).page, providedPassword),
        'Cache-Control': 'private, no-store',
      },
    })
  }
  if (access.reason === 'private') {
    return renderNotFoundPage()
  }

  const config = normalizeShellConfig(await getConfig())
  const appearance = config.settings.customization.published
  const showFooter = showsShareFooter(
    appearance,
    config.settings.general.credits.showFooter
  )

  const bodyHtml = renderPublicState({
    appearance,
    iconHtml: iconSvg.lock('h-6 w-6'),
    title: FILE_PASSWORD_TITLE,
    description: FILE_PASSWORD_DESCRIPTION,
    showFooter,
    backLink: file.folder
      ? { href: sharedFolderUrl(token), label: file.folder.name }
      : null,
    bodyHtml: renderFilePasswordForm(
      sharedFolderFileUrl(token, fileId),
      filePasswordProblem(access)
    ),
  })

  const html = renderZeroJsDocument({
    config,
    title: 'Protected file',
    description: 'This file is protected.',
    headExtra: SHARED_FOLDER_HEAD_EXTRA,
    bodyHtml: `<div class="flex-1">${bodyHtml}</div>`,
  })

  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
    },
  })
}
