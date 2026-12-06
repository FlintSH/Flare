import { definePlugin } from 'flare-plugin'

export default definePlugin({
  name: 'Block file types',
  version: '1.0.0',
  description: 'Refuses uploads with the extensions you list.',
  icon: 'ban',
  permissions: ['uploads:refuse'],
  settings: {
    extensions: {
      type: 'list',
      label: 'Extensions to refuse',
      help: 'Without the dot. Letter case doesn’t matter.',
      default: ['exe', 'msi', 'bat', 'cmd', 'com', 'scr'],
    },
    message: {
      type: 'text',
      label: 'Message',
      default: 'Programs can’t be uploaded here.',
    },
  },

  onUpload(upload, { settings }) {
    const dot = upload.name.lastIndexOf('.')
    if (dot < 0) return
    const extension = upload.name.slice(dot + 1).toLowerCase()
    const listed = settings.extensions.map((item) =>
      item.replace(/^\./, '').toLowerCase()
    )
    if (listed.includes(extension)) return { refuse: settings.message }
  },

  tests: [
    {
      name: 'Refuses a program',
      upload: { name: 'setup.exe', type: 'application/x-msdownload' },
      expect: { refuse: 'Programs can’t be uploaded here.' },
    },
    {
      name: 'Ignores letter case',
      upload: { name: 'INSTALL.MSI', type: 'application/x-msi' },
      expect: { refuse: true },
    },
    {
      name: 'Lets other files through',
      upload: { name: 'notes.txt', type: 'text/plain' },
      expect: null,
    },
    {
      name: 'Uses the extensions you set',
      upload: { name: 'clip.mov', type: 'video/quicktime' },
      settings: { extensions: ['mov'] },
      expect: { refuse: true },
    },
  ],
})
