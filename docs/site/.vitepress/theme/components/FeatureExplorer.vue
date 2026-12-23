<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { withBase } from 'vitepress'
const category = ref('Everything')
const query = ref('')
const categories = [
  'Everything',
  'Share',
  'Organize',
  'Personalize',
  'Automate',
  'Host & administer',
]
const features = [
  [
    'Share',
    'File uploads',
    'Drop, choose or paste files and whole folders from any page, follow and pause/resume parallel transfers in the corner upload panel or full Upload view, and copy links or open folders as they finish. Large files upload in adaptive chunks and folders recreate their subfolders automatically.',
    '/guide/uploading',
  ],
  [
    'Share',
    'Paste anywhere',
    'Paste a file or text across the dashboard to upload it or open a draft in Paste. Shorten web addresses in Links.',
    '/guide/moving-around',
  ],
  [
    'Organize',
    'Search everything',
    'Ctrl+K or ⌘K on any page opens one search for your files, links, folders, pages and settings, by the words you’d use, such as “sharex” or “2fa”, and starts things such as a new folder, a tool connection or an invite.',
    '/guide/moving-around',
  ],
  [
    'Share',
    'File and link sheets',
    'Click any file or short link for one place with its preview, link and every setting you can change: access, password, expiry, folder, tags, QR code.',
    '/guide/moving-around',
  ],
  [
    'Share',
    'Rich previews',
    'Images, video, audio, PDFs, CSV and TSV tables, plain text, and syntax-highlighted code, each under the file’s name, type, size, and actions.',
    '/guide/sharing',
  ],
  [
    'Share',
    'Sharing controls',
    'Public or private access, password protection, expiring links, and view/download counts.',
    '/guide/sharing',
  ],
  [
    'Share',
    'Embeds & link previews',
    'Show an image or video on its own where a link is pasted, with a frame from the video in its real shape, or a card you write with placeholders, an author line, and an accent color.',
    '/guide/embeds',
  ],
  [
    'Share',
    'Pastes & code',
    'Write or paste text in an editor that highlights it like the share page, then share it as a file with the same options as an upload.',
    '/guide/pastes',
  ],
  [
    'Share',
    'Short links',
    'Create a short URL on your domain with an ending of your choice, change where it leads later, and follow its click count.',
    '/guide/short-links',
  ],
  [
    'Share',
    'Screenshot tools',
    'Connect ShareX, iTake, Flameshot, Spectacle or a Bash script. Each download is its own connection, with its own token and upload settings, that you can delete without touching the others.',
    '/guide/screenshot-tools',
  ],
  [
    'Organize',
    'Folders & subfolders',
    'Give files a home, create a folder right where you pick one, move files or whole folders, and share direct public contents in a folder gallery. Keep the contents or delete the entire folder tree.',
    '/guide/folders',
  ],
  [
    'Organize',
    'Tags & automatic rules',
    'Create a tag where you pick one, edit tags across a retained selection, filter by a tag, and tag files automatically by filename or extracted image text, including files you already have. Delete a tag alone or with all files carrying it.',
    '/guide/tags',
  ],
  [
    'Organize',
    'Rename a file',
    'Change the name on the share page and in downloads while keeping existing links working.',
    '/guide/library#rename-a-file',
  ],
  [
    'Organize',
    'Search & filters',
    'Find files by name, OCR text, or what they show. Type, access, tag and upload date filters sit in the same search field as tokens, from one Filter panel or by typing them.',
    '/guide/library',
  ],
  [
    'Organize',
    'Continuous file timeline',
    'Scroll through every matching file and use a quiet date rail to jump into your upload history.',
    '/guide/library',
  ],
  [
    'Organize',
    'Bulk actions',
    'Select up to 100 files, even across a long scroll, and move, tag, change access and expiration, archive or delete them together.',
    '/guide/library#work-with-several-files',
  ],
  [
    'Organize',
    'Image gallery',
    'Browse images by month, see a frame from every video, open the lightbox, and navigate with keyboard arrows or touch.',
    '/guide/library',
  ],
  [
    'Organize',
    'Archives',
    'Browse ZIP, TAR, and TAR.GZ archives of any size, preview images, video, audio, and text inside them, or extract and create ZIP/TAR.GZ files in your own library.',
    '/guide/archives',
  ],
  [
    'Organize',
    'Visual search',
    'Find images and videos by describing them, with a model that runs on your server. Optional.',
    '/admin/index#visual-search',
  ],
  [
    'Organize',
    'OCR',
    'Read the text in images, on your server, for searching and automatic tagging. Older images can be read again from Settings.',
    '/admin/index#background-image-ocr',
  ],
  [
    'Personalize',
    'Upload profiles',
    'Set a Default for every upload and keep named profiles with access, expiration, folder, tags, file naming, and share page style. Save them straight from the Upload page.',
    '/guide/upload-profiles',
  ],
  [
    'Personalize',
    'Appearance studio',
    'Preview and publish your identity, light/dark palettes, typography, and shared-page layout.',
    '/admin/appearance',
  ],
  [
    'Personalize',
    'Portable profiles & packs',
    'Export upload profiles and appearance designs to files. An imported profile leaves out tags and folders the new account doesn’t have.',
    '/admin/appearance',
  ],
  [
    'Personalize',
    'Your account',
    'Manage your name, avatar, email address, vanity URL, password, and data export. Switch your theme from the avatar menu.',
    '/guide/account',
  ],
  [
    'Personalize',
    'Two-factor authentication',
    'Protect password sign-in with authenticator codes (2FA) and keep one-time recovery codes for a lost device.',
    '/guide/security',
  ],
  [
    'Personalize',
    'Passkeys',
    'Sign in with your device or security key; optionally require a passkey and save separate emergency recovery codes.',
    '/guide/security',
  ],
  [
    'Personalize',
    'Login history & active sessions',
    'Review recent sign-ins and their device details, then sign out one browser or every browser except the one you are using.',
    '/guide/account',
  ],
  [
    'Host & administer',
    'Instance audit log',
    'Investigate file activity, background processing, access failures, role changes, and settings with searchable audit events.',
    '/admin/audit',
  ],
  [
    'Host & administer',
    'Maintenance & instance health',
    'Inspect PostgreSQL, storage, tools, and background queues, scan for orphaned or missing objects with safety guards, recalculate drifted quotas, prune expired records, and export redacted diagnostics.',
    '/admin/maintenance',
  ],
  [
    'Automate',
    'Scoped API tokens',
    'Give each integration its own revocable permissions, expiration, and optional upload settings.',
    '/api/authentication',
  ],
  [
    'Automate',
    'Upload & listing API',
    'Use multipart or chunked uploads, list files, and create or manage short links, from servers or, once the instance allows their origin, from web apps in the browser.',
    '/api/files',
  ],
  [
    'Automate',
    'Signed webhooks',
    'React to file.ready events with HMAC signatures, retries, test events, and delivery history.',
    '/api/webhooks',
  ],
  [
    'Automate',
    'AI agents (MCP)',
    'Connect Claude Code, Codex, Cursor, Claude, ChatGPT, and other MCP clients to your account by signing in through your browser. They find, read, and organize files, upload and download whole folders, look inside, extract, or create an archive, set up upload profiles and integrations, and manage invites within the actions you allow. Where an administrator allows it, they can help administer the instance too.',
    '/guide/agents',
  ],
  [
    'Host & administer',
    'Guided setup',
    'Create an administrator, choose storage and registration policy, then optionally personalize and configure email.',
    '/admin/setup',
  ],
  [
    'Host & administer',
    'Local or S3 storage',
    'Use persistent disk or an S3-compatible bucket, with a PostgreSQL database for metadata.',
    '/hosting/storage',
  ],
  [
    'Host & administer',
    'Roles & permissions',
    'Combine permission groups, delegate moderation or design, and protect administrator access with role hierarchy.',
    '/admin/roles',
  ],
  [
    'Host & administer',
    'Invite links',
    'Let people join a private instance with a link. Set uses, expiry, and roles; see who joined; let members invite within limits.',
    '/guide/invites',
  ],
  [
    'Host & administer',
    'Access & moderation',
    'Manage users, roles, shared storage quotas, registration, and uploaded content.',
    '/admin/users',
  ],
  [
    'Host & administer',
    'Account email',
    'Optional SMTP delivery, password recovery, address verification, and confirmed email changes.',
    '/admin/email',
  ],
  [
    'Host & administer',
    'OpenID Connect',
    'Connect an identity provider, control provisioning, and retain a local administrator recovery route.',
    '/admin/sso',
  ],
  [
    'Host & administer',
    'Backups and upgrades',
    'Back up the database and files, preserve secrets, upgrade carefully, and diagnose failures.',
    '/hosting/maintenance',
  ],
]
const filtered = computed(() =>
  features.filter(
    (item) =>
      (category.value === 'Everything' || item[0] === category.value) &&
      item.join(' ').toLowerCase().includes(query.value.toLowerCase())
  )
)
// Cards sit under their area, so the area is said once instead of on each card.
// Every area stays in the page, hidden while it has nothing to show, so the
// outline's links to them always have somewhere to go.
const groups = computed(() =>
  categories.slice(1).map((name) => ({
    name,
    id: name.toLowerCase().replace(/[^a-z]+/g, '-'),
    items: filtered.value.filter((item) => item[0] === name),
  }))
)

// A link to an area that the current search or filter hides shows everything
// again and goes there.
async function showArea(hash) {
  const id = decodeURIComponent(hash.slice(1))
  const group = groups.value.find((item) => item.id === id)
  if (!group || (category.value === 'Everything' && group.items.length)) return
  category.value = 'Everything'
  query.value = ''
  await nextTick()
  // The site's own scroll for this link runs on the next frame and still has
  // the hidden area's position, so go to the area after it.
  requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView())
}
const onHashChange = () => showArea(location.hash)
// Following a link to the area already in the address does not change the
// hash, so clicks on such links are handled as well.
function onLinkClick(event) {
  const link = event.target.closest?.('a[href]')
  if (link?.origin === location.origin && link.pathname === location.pathname)
    showArea(link.hash)
}
onMounted(() => {
  window.addEventListener('hashchange', onHashChange)
  document.addEventListener('click', onLinkClick)
})
onUnmounted(() => {
  window.removeEventListener('hashchange', onHashChange)
  document.removeEventListener('click', onLinkClick)
})
</script>

<template>
  <section class="feature-explorer" aria-label="Filter Flare features">
    <label class="visually-hidden" for="feature-query">Search features</label>
    <input
      id="feature-query"
      v-model="query"
      type="search"
      placeholder="Search features"
      class="demo-input"
    />
    <div class="filter-pills" aria-label="Feature categories">
      <button
        v-for="item in categories"
        :key="item"
        :aria-pressed="category === item"
        @click="category = item"
      >
        {{ item }}
      </button>
    </div>
    <!-- A count only says something once a search or filter has changed it. -->
    <p class="result-count" role="status">
      {{
        filtered.length === features.length
          ? ''
          : `${filtered.length} of ${features.length} features`
      }}
    </p>
    <div
      v-for="group in groups"
      v-show="group.items.length"
      :key="group.name"
      class="feature-group"
    >
      <!-- A chosen area is already named by its filter. -->
      <h2 v-show="category === 'Everything'" :id="group.id">
        {{ group.name }}
      </h2>
      <div class="feature-grid">
        <a
          v-for="item in group.items"
          :key="item[1]"
          :href="withBase(item[3].replace(/(#|$)/, '.html$1'))"
          class="feature-card"
        >
          <h3>{{ item[1] }}</h3>
          <p>{{ item[2] }}</p>
        </a>
      </div>
    </div>
    <p v-if="!filtered.length">
      No matches. Try another word or choose Everything.
    </p>
  </section>
</template>
