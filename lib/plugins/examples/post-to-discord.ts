import { definePlugin } from 'flare-plugin'

export default definePlugin({
  name: 'Post to Discord',
  version: '1.1.0',
  description:
    'Posts new public images, or one you pick, to a Discord channel.',
  icon: 'message-square',
  network: ['discord.com'],
  settings: {
    webhook: {
      type: 'secret',
      label: 'Discord webhook URL',
      help: 'In Discord: Edit Channel › Integrations › Webhooks › Copy Webhook URL.',
      required: true,
    },
    imagesOnly: { type: 'boolean', label: 'Only images', default: true },
  },

  async onFileReady(file, { settings, fetch }) {
    // Private or password-protected: there is no link to post.
    if (!file.url) return
    if (settings.imagesOnly && !file.type.startsWith('image/')) return
    await fetch(settings.webhook, {
      method: 'POST',
      // A file name can't ping anyone.
      json: { content: file.url, allowed_mentions: { parse: [] } },
    })
  },

  actions: {
    // Flare asks first: "Post harbour-dawn.jpg to Discord?"
    post: {
      title: 'Post to Discord',
      for: ['image/*'],
      async run(file, { settings, fetch }) {
        // Its share page, which asks for the password or, for a private
        // file, opens only for people who can already open it.
        await fetch(settings.webhook, {
          method: 'POST',
          json: { content: file.url, allowed_mentions: { parse: [] } },
        })
        return { toast: 'Posted to Discord' }
      },
    },
  },

  tests: [
    {
      name: 'Posts a public image',
      file: { name: 'harbour-dawn.jpg', type: 'image/jpeg' },
      respond: { 'discord.com': 204 },
      expect: {
        requests: [{ method: 'POST', host: 'discord.com' }],
        outcome: 'done',
      },
    },
    {
      name: 'Skips a private image',
      file: {
        name: 'harbour-dawn.jpg',
        type: 'image/jpeg',
        visibility: 'private',
      },
      expect: null,
    },
    {
      name: 'Skips an image with a password',
      file: { name: 'harbour-dawn.jpg', type: 'image/jpeg', hasPassword: true },
      expect: null,
    },
    {
      name: 'Skips other files',
      file: { name: 'notes.pdf', type: 'application/pdf' },
      expect: null,
    },
    {
      name: 'Posts any file with Only images off',
      file: { name: 'notes.pdf', type: 'application/pdf' },
      settings: { imagesOnly: false },
      expect: { requests: [{ method: 'POST', host: 'discord.com' }] },
    },
    {
      name: 'Tries again when Discord is busy',
      file: { name: 'harbour-dawn.jpg', type: 'image/jpeg' },
      respond: { 'discord.com': 429 },
      expect: { outcome: 'retry' },
    },
    {
      name: 'Fails when Discord refuses it',
      file: { name: 'harbour-dawn.jpg', type: 'image/jpeg' },
      respond: { 'discord.com': 403 },
      expect: { outcome: 'failed' },
    },
    {
      name: 'Posts an image you pick, even a private one',
      action: 'post',
      file: {
        name: 'harbour-dawn.jpg',
        type: 'image/jpeg',
        visibility: 'private',
      },
      respond: { 'discord.com': 204 },
      expect: {
        requests: [{ method: 'POST', host: 'discord.com' }],
        result: { toast: 'Posted to Discord' },
      },
    },
    {
      name: 'Says when Discord refuses a picked image',
      action: 'post',
      file: { name: 'harbour-dawn.jpg', type: 'image/jpeg' },
      respond: { 'discord.com': 403 },
      expect: { outcome: 'failed' },
    },
  ],
})
