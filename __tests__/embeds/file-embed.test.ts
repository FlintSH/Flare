import { describe, expect, it } from 'vitest'

import {
  type AppearanceDocument,
  DEFAULT_APPEARANCE,
} from '@/lib/customization/schema'
import { identifyCrawler } from '@/lib/embeds/crawlers'
import { embedHeadHtml, embedHtml } from '@/lib/embeds/document'
import {
  type EmbedFileRow,
  type FileEmbedRequest,
  fileEmbed,
} from '@/lib/embeds/file-embed'
import { personalEmbedSchema } from '@/lib/embeds/schema'

const DISCORD = identifyCrawler('Discordbot/2.0')
const TWITTER = identifyCrawler('Twitterbot/1.0')
const WHATSAPP = identifyCrawler('WhatsApp/2.23.20.0 A')

const image: EmbedFileRow = {
  id: 'file',
  name: 'photo.png',
  urlPath: '/owner/photo.png',
  path: 'uploads/owner/photo.png',
  mimeType: 'image/png',
  size: 1.8,
  visibility: 'PUBLIC',
  password: null,
  userId: 'owner-id',
  views: 128,
  uploadedAt: new Date('2026-11-12T10:00:00Z'),
  uploadOptions: null,
  user: { name: 'Mira', preferences: {} },
}
const video = {
  ...image,
  name: 'clip.mp4',
  urlPath: '/owner/clip.mp4',
  mimeType: 'video/mp4',
}
// A portrait phone video's frame, as `videoPoster` measures it.
const frame = { width: 1280, height: 720 }
const portrait = { width: 405, height: 720 }
const archive = {
  ...image,
  name: 'backup.zip',
  urlPath: '/owner/backup.zip',
  mimeType: 'application/zip',
}

function appearance(
  sharing: Partial<AppearanceDocument['sharing']> = {}
): AppearanceDocument {
  return {
    ...DEFAULT_APPEARANCE,
    sharing: { ...DEFAULT_APPEARANCE.sharing, ...sharing },
  }
}

function embed(request: Partial<FileEmbedRequest> = {}) {
  return fileEmbed({
    file: image,
    ownerId: 'owner',
    personal: null,
    access: { allowed: true, isOwner: false, canModerate: false },
    origin: 'https://flare.example',
    appearance: appearance(),
    signedStorage: false,
    crawler: DISCORD,
    ...request,
  })
}

function page(request: Partial<FileEmbedRequest> = {}) {
  const answer = embed(request)
  if (answer.kind !== 'document') throw new Error(`Got ${answer.kind}`)
  return answer.document
}

describe('direct media, the default', () => {
  it('sends an app that shows images on their own to the image', () => {
    expect(embed()).toEqual({
      kind: 'redirect',
      location: '/owner/photo.png/raw',
    })
  })

  it('gives an app that needs a page the card with the image in it', () => {
    const document = page({ crawler: TWITTER })
    expect(document.media).toEqual({
      kind: 'image',
      url: 'https://flare.example/owner/photo.png/raw',
      type: 'image/png',
      alt: 'photo.png',
    })
    expect(document.card).toMatchObject({
      siteName: 'Flare',
      title: 'photo.png (1.8 MB)',
      description: 'Uploaded by Mira',
    })
    const html = embedHtml(document)
    expect(html).toContain(
      '<meta name="twitter:card" content="summary_large_image">'
    )
    expect(html).toContain(
      '<meta property="og:url" content="https://flare.example/owner/photo.png">'
    )
  })

  it('shows a video as its player and title alone', () => {
    const document = page({ file: video, videoFrame: frame })
    expect(document.card).toEqual({
      siteName: '',
      author: '',
      title: 'clip.mp4 (1.8 MB)',
      description: '',
      color: '',
    })
    expect(document.media).toEqual({
      kind: 'video',
      url: 'https://flare.example/owner/clip.mp4/raw',
      type: 'video/mp4',
      poster: 'https://flare.example/api/files/file/thumbnail?w=1280',
      width: 1280,
      height: 720,
    })
    const html = embedHtml(document)
    expect(html).toContain('<meta property="og:type" content="video.other">')
    expect(html).toContain(
      '<meta property="og:image" content="https://flare.example/api/files/file/thumbnail?w=1280">'
    )
    expect(html).toContain('<meta property="og:video:width" content="1280">')
    expect(html).toContain('<meta property="og:video:height" content="720">')
    expect(html).toContain(
      '<meta property="og:video:secure_url" content="https://flare.example/owner/clip.mp4/raw">'
    )
    expect(html).toContain(
      '<meta property="og:video:type" content="video/mp4">'
    )
    expect(html).not.toContain('twitter:card')
    expect(html).not.toContain('og:site_name')
  })

  it('falls back to the generic poster when the video has no frame', () => {
    const document = page({ file: video, videoFrame: null })
    expect(document.media).toMatchObject({
      poster: 'https://flare.example/video-poster.png',
      width: 1920,
      height: 1080,
    })
  })

  it('declares a portrait video in its own shape', () => {
    const html = embedHtml(page({ file: video, videoFrame: portrait }))
    expect(html).toContain('<meta property="og:image:width" content="405">')
    expect(html).toContain('<meta property="og:video:height" content="720">')
  })

  it('keeps the file password on the frame of a protected video', () => {
    const document = page({
      file: { ...video, password: 'hash' },
      password: 'open sesame',
      videoFrame: frame,
    })
    expect(document.media).toMatchObject({
      poster:
        'https://flare.example/api/files/file/thumbnail?password=open+sesame&w=1280',
    })
  })

  it('gives a file with nothing to show the card instead of its bytes', () => {
    const document = page({ file: archive })
    expect(document.media).toBeNull()
    expect(document.card.title).toBe('backup.zip (1.8 MB)')
    expect(embedHtml(document)).toContain(
      '<meta name="twitter:card" content="summary">'
    )
  })

  it('treats an image no app previews, such as SVG, as a file', () => {
    const svg = { ...image, name: 'logo.svg', mimeType: 'image/svg+xml' }
    expect(page({ file: svg }).media).toBeNull()
  })

  it('gives a video in a format apps do not play the card without a player', () => {
    const mkv = { ...video, name: 'clip.mkv', mimeType: 'video/x-matroska' }
    expect(page({ file: mkv, crawler: TWITTER }).media).toBeNull()
  })
})

describe('rich embeds', () => {
  const rich = appearance({
    embedMode: 'rich',
    authorTemplate: '{{uploader}}',
    embedColor: '#5b8def',
  })

  it('keeps the image inside the card for every app', () => {
    const document = page({ appearance: rich })
    expect(document.media?.kind).toBe('image')
    expect(document.card).toEqual({
      siteName: 'Flare',
      author: 'Mira',
      title: 'photo.png (1.8 MB)',
      description: 'Uploaded by Mira',
      color: '#5b8def',
    })
    const html = embedHtml(document)
    expect(html).toContain('<meta name="theme-color" content="#5b8def">')
    expect(html).toContain('<meta property="og:site_name" content="Flare">')
    expect(html).toContain(
      '<link rel="alternate" type="application/json+oembed" href="https://flare.example/api/oembed?url=https%3A%2F%2Fflare.example%2Fowner%2Fphoto.png&amp;format=json" title="photo.png (1.8 MB)">'
    )
  })

  it('offers no author lookup when the card has no author', () => {
    expect(page({ appearance: appearance({ embedMode: 'rich' }) }).oembed).toBe(
      null
    )
  })

  it("uses the owner's own mode and card when the instance allows it", () => {
    const personal = personalEmbedSchema.parse({
      mode: 'rich',
      design: 'custom',
      title: '{{filename}}',
      description: '',
      siteName: 'mira.example',
      color: '#ff0066',
    })
    expect(page({ personal }).card).toEqual({
      siteName: 'mira.example',
      author: '',
      title: 'photo.png',
      description: '',
      color: '#ff0066',
    })
    // With personal embeds off, the instance's applies again.
    expect(
      embed({ personal, appearance: appearance({ personalEmbeds: false }) })
    ).toEqual({ kind: 'redirect', location: '/owner/photo.png/raw' })
  })

  it('never shows what the instance hides, whoever wrote the card', () => {
    const file = {
      ...image,
      user: { name: 'Private Person', preferences: {} },
    }
    const document = page({
      file,
      personal: personalEmbedSchema.parse({
        mode: 'rich',
        design: 'custom',
        title: '{{filename}} ({{size}})',
        description: 'By {{uploader}}',
        author: '{{uploader}}',
      }),
      appearance: appearance({
        showFilename: false,
        showSize: false,
        showUploader: false,
      }),
    })
    expect(document.card).toMatchObject({
      author: '',
      title: 'Shared file',
      description: '',
    })
    expect(JSON.stringify(document)).not.toMatch(/Private Person|1\.80 MB/)
    expect(document.media).toMatchObject({ alt: 'Shared file' })
  })
})

describe('names longer than a title may be', () => {
  // A single-request upload can keep a name of several thousand characters.
  const long = { ...image, name: `${'n'.repeat(5000)}.png` }

  it('are cut when the name stands in for an empty title', () => {
    const { title } = page({
      file: long,
      crawler: TWITTER,
      personal: personalEmbedSchema.parse({ design: 'custom' }),
    }).card
    expect(title).toHaveLength(500)
    expect(title.endsWith('…')).toBe(true)
  })

  it('are cut in the title and in the image description alike', () => {
    const document = page({ file: long, crawler: TWITTER })
    expect(document.card.title).toHaveLength(500)
    expect(document.media).toMatchObject({ kind: 'image' })
    const alt = document.media?.kind === 'image' ? document.media.alt : ''
    expect(alt).toHaveLength(500)
    expect(alt.endsWith('…')).toBe(true)
  })
})

describe('addresses in a preview', () => {
  it('points a video at the media address when storage signs its URLs', () => {
    const document = page({
      file: video,
      crawler: TWITTER,
      signedStorage: true,
    })
    expect(document.media).toMatchObject({
      url: 'https://flare.example/owner/clip.mp4/media',
    })
  })

  it('keeps the vanity ID the link was shared under', () => {
    expect(page({ crawler: TWITTER, ownerId: 'mira' }).url).toBe(
      'https://flare.example/mira/photo.png'
    )
  })

  it('carries a file password in media links only', () => {
    const file = { ...image, password: 'hash' }
    const password = 'open sesame&more'
    const query = new URLSearchParams({ password })
    expect(embed({ file, password })).toEqual({
      kind: 'redirect',
      location: `/owner/photo.png/raw?${query}`,
    })
    const document = page({
      file,
      password,
      crawler: TWITTER,
      appearance: appearance({ authorTemplate: '{{uploader}}' }),
    })
    expect(document.url).toBe('https://flare.example/owner/photo.png')
    expect(document.media?.url).toBe(
      `https://flare.example/owner/photo.png/raw?${query}`
    )
    // The author lookup answers for public files without a password only.
    expect(document.oembed).toBeNull()
  })

  it('escapes every value it writes into the page', () => {
    const file = {
      ...image,
      name: '"><script>alert(1)</script>.png',
      urlPath: '/owner/x.png',
    }
    const html = embedHtml(page({ file, crawler: TWITTER }))
    expect(html).not.toContain('<script>')
    expect(html).toContain('&quot;&gt;&lt;script&gt;')
  })
})

describe('files not everyone may open', () => {
  it('keeps privileged viewer access out of share page metadata', () => {
    const request = {
      access: { allowed: true, isOwner: true, canModerate: false },
      crawler: null,
    } as const
    for (const file of [
      { ...video, visibility: 'PRIVATE' as const },
      { ...video, uploadOptions: { expiresAt: '2000-01-01T00:00:00Z' } },
    ]) {
      expect(embed({ ...request, file })).toEqual({ kind: 'missing' })
    }
    const document = page({
      ...request,
      file: { ...video, password: 'hash' },
      password: 'not-verified',
      videoFrame: frame,
    })
    const head = embedHeadHtml(document, { visitor: true })
    expect(head).toContain('Protected file - Flare')
    expect(head).not.toMatch(
      /not-verified|clip\.mp4|Mira|og:(video|image)|thumbnail|oembed/i
    )
  })

  it('tells nothing about a private file', () => {
    expect(
      embed({ access: { allowed: false, reason: 'private', status: 404 } })
    ).toEqual({ kind: 'missing' })
  })

  it('says only that a file behind a password is protected', () => {
    const document = page({
      file: { ...image, password: 'hash' },
      access: { allowed: false, reason: 'password_required', status: 401 },
    })
    expect(document).toEqual({
      url: 'https://flare.example/owner/photo.png',
      card: {
        siteName: '',
        author: '',
        title: 'Protected file - Flare',
        description: 'This file is protected.',
        color: '',
      },
      media: null,
      oembed: null,
      locked: true,
    })
    const html = embedHtml(document)
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">')
    expect(html).not.toMatch(/photo\.png\/raw|Mira/)
  })
})

describe('app quirks', () => {
  it('gives WhatsApp a description when the card has none', () => {
    const plain = appearance({ descriptionTemplate: '' })
    expect(page({ appearance: plain, crawler: TWITTER }).card.description).toBe(
      ''
    )
    expect(
      page({ appearance: plain, crawler: WHATSAPP }).card.description
    ).toBe(DEFAULT_APPEARANCE.brand.tagline)
  })
})

describe('the share page and the crawler page', () => {
  it('say the same thing', () => {
    for (const file of [image, video, archive]) {
      const document = page({
        file,
        crawler: null,
        appearance: appearance({
          authorTemplate: '{{uploader}}',
          embedColor: '#5b8def',
        }),
      })
      const html = embedHtml(document)
      const headHtml = embedHeadHtml(document, { visitor: true })
      expect(html).toContain(`<title>${document.card.title}</title>`)
      expect(headHtml).toContain(`<title>${document.card.title}</title>`)
      expect(headHtml).not.toContain('theme-color')
      for (const value of [
        document.url,
        document.card.title,
        document.card.description,
        document.card.siteName,
        document.media?.url,
        document.media?.type,
      ].filter((value): value is string => Boolean(value))) {
        expect(html, value).toContain(value.replace(/&/g, '&amp;'))
        expect(headHtml, value).toContain(value.replace(/&/g, '&amp;'))
      }
    }
  })

  it('give a visitor a Twitter card of a video poster, which crawlers are not sent', () => {
    const document = page({
      file: video,
      crawler: null,
      videoFrame: frame,
    })
    const visitor = embedHeadHtml(document, { visitor: true })
    const poster = 'https://flare.example/api/files/file/thumbnail?w=1280'
    expect(visitor.match(/<meta name="twitter:[^>]*>/g)).toEqual([
      '<meta name="twitter:card" content="summary_large_image">',
      '<meta name="twitter:title" content="clip.mp4 (1.8 MB)">',
      '<meta name="twitter:description" content="Uploaded by Mira">',
      `<meta name="twitter:image" content="${poster}">`,
      '<meta name="twitter:image:width" content="1280">',
      '<meta name="twitter:image:height" content="720">',
    ])
    expect(embedHtml(document)).not.toContain('twitter:')
  })

  it('give a visitor every tag an unknown fetcher needs', () => {
    const head = embedHeadHtml(page({ crawler: null }), { visitor: true })
    const raw = 'https://flare.example/owner/photo.png/raw'
    for (const tag of [
      '<meta property="og:type" content="website">',
      '<meta property="og:url" content="https://flare.example/owner/photo.png">',
      '<meta property="og:site_name" content="Flare">',
      `<meta property="og:image" content="${raw}">`,
      '<meta property="og:image:type" content="image/png">',
      '<meta property="og:image:alt" content="photo.png">',
      '<meta name="twitter:card" content="summary_large_image">',
      `<meta name="twitter:image" content="${raw}">`,
      '<meta name="twitter:image:alt" content="photo.png">',
    ])
      expect(head).toContain(tag)
  })
})
