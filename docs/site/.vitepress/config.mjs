import { readFileSync } from 'node:fs'
import { defineConfig } from 'vitepress'
import { productNavigation } from '../scripts/product-home.mjs'
import { writeRedirects } from '../scripts/redirects.mjs'

const buildInfo = JSON.parse(
  readFileSync(new URL('../public/build-info.json', import.meta.url), 'utf8')
)

const base = process.env.DOCS_BASE || '/'
if (!base.startsWith('/') || !base.endsWith('/')) {
  throw new Error('DOCS_BASE must begin and end with /, for example /flare/.')
}
const group = (text, entries) => ({
  text,
  items: entries.map(([text, link]) => ({ text, link })),
})

export default defineConfig({
  title: 'Flare Docs',
  description:
    'Your files. Your server. Your rules. Learn to share, customize, automate, and self-host Flare.',
  lang: 'en-US',
  base,
  appearance: 'dark',
  lastUpdated: true,
  srcExclude: ['test-results/**', 'playwright-report/**'],
  buildEnd: writeRedirects,
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: `${base}icon.svg` }],
    ['link', { rel: 'stylesheet', href: `${base}flare-theme.css` }],
    [
      'link',
      {
        rel: 'preload',
        href: `${base}fonts/Inter-VariableFont_opsz_wght.ttf`,
        as: 'font',
        type: 'font/ttf',
        crossorigin: '',
      },
    ],
    ['meta', { name: 'theme-color', content: '#010610' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { name: 'flare:version', content: buildInfo.version }],
    ...(buildInfo.commit
      ? [['meta', { name: 'flare:commit', content: buildInfo.commit }]]
      : []),
  ],
  markdown: {
    lineNumbers: false,
    theme: {
      light: 'github-light-high-contrast',
      dark: 'github-dark-high-contrast',
    },
  },
  // Do not inherit the application's PostCSS/Tailwind configuration.
  vite: { css: { postcss: { plugins: [] } } },
  themeConfig: {
    buildInfo,
    logo: '/icon.svg',
    siteTitle: 'Flare',
    nav: productNavigation,
    search: { provider: 'local', options: { detailedView: true } },
    outline: { level: [2, 3], label: 'On this page' },
    socialLinks: [
      {
        icon: {
          svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 19c-4.3 1.3-4.3-2.5-6-3m12 6v-3.9a3.4 3.4 0 0 0-.9-2.7c3-.3 6.2-1.5 6.2-6.8A5.3 5.3 0 0 0 19 5a4.9 4.9 0 0 0-.1-3.6s-1.2-.4-3.9 1.4a13.4 13.4 0 0 0-7 0C5.3 1 4.1 1.4 4.1 1.4A4.9 4.9 0 0 0 4 5a5.3 5.3 0 0 0-1.3 3.7c0 5.3 3.2 6.5 6.2 6.8a3.4 3.4 0 0 0-.9 2.7V22"/></svg>',
        },
        ariaLabel: 'Flare on GitHub',
        link: 'https://github.com/FlintSH/Flare',
      },
    ],
    editLink: {
      pattern: 'https://github.com/FlintSH/Flare/edit/main/docs/site/:path',
      text: 'Improve this page',
    },
    sidebar: [
      group('Discover', [
        ['Home', '/'],
        ['Features', '/features'],
      ]),
      group('Use Flare', [
        ['Start here', '/guide/'],
        ['Upload files', '/guide/uploading'],
        ['Files, folders & tags', '/guide/library'],
        ['Sharing & privacy', '/guide/sharing'],
        ['Screenshot tools', '/guide/screenshot-tools'],
        ['Pastes & short links', '/guide/pastes'],
        ['Connect an agent', '/guide/agents'],
        ['Your account', '/guide/account'],
      ]),
      group('Self-host', [
        ['Docker Compose', '/hosting/docker'],
        ['Railway', '/hosting/railway'],
        ['Domains & HTTPS', '/hosting/reverse-proxy'],
        ['Storage & quotas', '/hosting/storage'],
        ['Environment variables', '/hosting/configuration'],
        ['Backups & upgrades', '/hosting/maintenance'],
        ['Troubleshooting', '/hosting/troubleshooting'],
      ]),
      group('Administer', [
        ['Administration', '/admin/'],
        ['Users & roles', '/admin/roles'],
        ['Audit log', '/admin/audit'],
        ['Appearance studio', '/admin/appearance'],
        ['Account email', '/admin/email'],
        ['Single sign-on', '/admin/sso'],
      ]),
      group('Build integrations', [
        ['API', '/api/'],
        ['Files API', '/api/files'],
        ['Webhooks', '/api/webhooks'],
        ['MCP server', '/api/mcp'],
      ]),
      group('Project', [
        ['Changelog', '/changelog'],
        ['Versions & changes', '/versions'],
        ['Contribute to the docs', '/contributing'],
      ]),
    ],
  },
})
