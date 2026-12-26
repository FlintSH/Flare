import { DEFAULT_APPEARANCE } from '@/lib/customization/defaults'

/** The settings a page's shell reads, as `getConfig` answers them. */
export const shellConfig = {
  settings: {
    advanced: { customCSS: '' },
    appearance: { theme: 'system' },
    customization: { published: DEFAULT_APPEARANCE },
    general: {
      credits: { showFooter: true },
      mcp: { enabled: false },
      storage: {
        maxUploadSize: { value: 100, unit: 'MB', unlimited: false },
        quotas: { enabled: false, default: { value: 1, unit: 'GB' } },
      },
    },
  },
}
