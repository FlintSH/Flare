import { expect, it } from 'vitest'

import { fileListFilters } from '@/lib/files/list-filters'

const filters = (query: string, visualIds: string[] = []) =>
  fileListFilters('user', new URLSearchParams(query), visualIds)

// PostgreSQL keeps memory for every different statement a connection prepares.
it.each([
  ['types', 'types=image/png', 'types=image/png,text/plain,,video/mp4,a,b'],
  ['ids', 'ids=one', 'ids=one,two,three'],
  [
    'visibility',
    'visibility=public',
    'visibility=public,PUBLIC,Public,public,public',
  ],
])(
  'keeps the statement the same for any number of %s',
  (_name, one, several) => {
    expect(filters(several).sql.text).toBe(filters(one).sql.text)
  }
)

it.each(['search=cat', 'search=%00'])(
  'keeps the statement the same for any number of visual matches of %s',
  (query) => {
    expect(filters(query, ['a', 'b', 'c']).sql.text).toBe(
      filters(query, ['a']).sql.text
    )
  }
)

it('asks for each type once', () => {
  const { where, sql } = filters('types=text/plain,image/png,text/plain')
  expect(where.AND).toEqual([{ mimeType: { in: ['text/plain', 'image/png'] } }])
  expect(sql.values).toEqual(['user', ['text/plain', 'image/png']])
})
