/**
 * Classes shared by React and the public pages written as HTML
 * (server/html).
 */

/**
 * The column shared by public pages: share pages, shared folders, password
 * prompts and the not-found page. It matches the dashboard's content column,
 * so headers, content and the footer share edges at every width.
 */
export const publicColumnClassName = 'mx-auto w-full min-w-0 max-w-7xl px-4'

/** A header chip: the instance brand, or the uploader on a share page. */
export const publicChipClassName =
  'inline-flex h-10 min-w-0 max-w-full items-center rounded-full border border-border/60 bg-panel px-3 shadow-sm sm:px-4'

/** A translucent panel on the page background, as used by page sections. */
export const pagePanelClassName =
  'rounded-2xl border border-border/60 bg-panel p-4 sm:p-6 shadow-sm'

/** The one link style on sign-in cards and public prompts. */
export const authLinkClassName =
  'rounded-sm font-medium text-foreground underline underline-offset-4 transition-colors hover:text-primary hover:decoration-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background'
