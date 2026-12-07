import { definePlugin } from 'flare-plugin'

export default definePlugin({
  name: 'Copy as Markdown',
  version: '1.0.0',
  description: 'Adds Copy as Markdown to images, ready to paste into a README.',
  icon: 'clipboard-copy',

  actions: {
    markdown: {
      title: 'Copy as Markdown',
      icon: 'clipboard-copy',
      for: ['image/*'],
      run: (file) => ({
        // A file with a password has no direct link: copy a link to its page.
        copy: file.rawUrl
          ? `![${file.name}](${file.rawUrl})`
          : `[${file.name}](${file.url})`,
      }),
    },
  },

  tests: [
    {
      name: 'Copies an image',
      action: 'markdown',
      file: { name: 'harbour-dawn.jpg', type: 'image/jpeg' },
      expect: {
        result: {
          copy: '![harbour-dawn.jpg](https://flare.example/test/harbour-dawn.jpg/raw)',
        },
      },
    },
    {
      name: 'Copies a private image, which opens only for you',
      action: 'markdown',
      file: {
        name: 'floor-plan.png',
        type: 'image/png',
        visibility: 'private',
      },
      expect: {
        result: {
          copy: '![floor-plan.png](https://flare.example/test/floor-plan.png/raw)',
        },
      },
    },
    {
      name: 'Copies a link to the page of an image with a password',
      action: 'markdown',
      file: { name: 'draft-cover.png', type: 'image/png', hasPassword: true },
      expect: {
        result: {
          copy: '[draft-cover.png](https://flare.example/test/draft-cover.png)',
        },
      },
    },
  ],
})
