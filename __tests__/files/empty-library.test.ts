import { createElement } from 'react'

import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { EmptyLibrary } from '@/components/dashboard/file-grid/library-parts'

import { readLibraryFilters } from '@/lib/library/contract'

/** What the library says under “No files tagged …” to a role. */
function hint(...permissions: string[]) {
  const html = renderToStaticMarkup(
    createElement(EmptyLibrary, {
      filters: readLibraryFilters(new URLSearchParams('tag=t1')),
      narrowed: true,
      tags: [{ id: 't1', name: 'client' }],
      user: { permissions },
      empty: { title: 'No files', action: 'Clear filters', changes: {} },
      listOpen: false,
      onWayOut: () => {},
      onAllFiles: () => {},
    })
  )
  return html.match(/<p[^>]*>([^<]*)<\/p>/)?.[1] ?? null
}

describe('a tag with no files yet', () => {
  it('says how it gets some to a role that can tag', () => {
    expect(hint('files.update', 'tags.manage')).toBe(
      'Open a file and add this tag under Tags, select several files, or give it an automatic rule in Manage tags.'
    )
  })

  // Tagging a file needs `tags.manage`, so the words never name Manage tags
  // to a role without it.
  it('says nothing to a role without Manage tags, or one that can’t change files', () => {
    expect(hint('files.update')).toBeNull()
    expect(hint('tags.manage')).toBeNull()
    expect(hint()).toBeNull()
  })
})
