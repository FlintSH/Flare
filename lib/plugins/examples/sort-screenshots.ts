import { definePlugin } from 'flare-plugin'

export default definePlugin({
  name: 'Sort screenshots',
  version: '1.0.0',
  description: 'Files named like screenshots go to a Screenshots folder.',
  icon: 'camera',
  permissions: ['files:organize'],
  settings: {
    folder: { type: 'folder', label: 'Folder', default: 'Screenshots' },
  },

  onUpload(upload, { settings }) {
    if (/^(Screenshot|CleanShot|Screen Shot)/.test(upload.name))
      return { folder: settings.folder, tags: ['screenshot'] }
  },

  tests: [
    {
      name: 'Moves a screenshot',
      upload: { name: 'Screenshot 2026-12-06 at 14.03.png', type: 'image/png' },
      expect: { changes: { folder: 'Screenshots', tags: ['screenshot'] } },
    },
    {
      name: 'Uses the folder you set',
      upload: { name: 'CleanShot 2026-12-06.png', type: 'image/png' },
      settings: { folder: 'Captures' },
      expect: { changes: { folder: 'Captures', tags: ['screenshot'] } },
    },
    {
      name: 'Leaves other files alone',
      upload: { name: 'invoice.pdf', type: 'application/pdf' },
      expect: null,
    },
  ],
})
