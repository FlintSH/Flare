import type { Prisma, PrismaClient } from '@prisma/client'

import emailDefaults from '@/lib/email/defaults.json'

const CONFIG_KEY = 'flare_config'

/**
 * What a new instance stores. The app reads it through `configSchema`, which
 * fills in every setting that isn't listed here.
 */
const NEW_INSTANCE_CONFIG = {
  version: '1.1.0',
  settings: {
    email: emailDefaults,
    general: {
      setup: {
        completed: false,
        completedAt: null,
      },
      registrations: {
        enabled: true,
        disabledMessage: '',
      },
      storage: {
        provider: 'local',
        s3: {
          bucket: '',
          region: '',
          accessKeyId: '',
          secretAccessKey: '',
          endpoint: '',
          forcePathStyle: false,
        },
        quotas: {
          enabled: false,
          default: {
            value: 10,
            unit: 'GB',
          },
        },
        maxUploadSize: {
          value: 100,
          unit: 'MB',
        },
      },
      credits: {
        showFooter: true,
      },
      ocr: {
        enabled: true,
      },
    },
    appearance: {
      theme: 'dark',
      favicon: null,
      customColors: {
        card: '222.2 84% 4.9%',
        ring: '212.7 26.8% 83.9%',
        input: '217.2 32.6% 17.5%',
        muted: '217.2 32.6% 17.5%',
        accent: '217.2 32.6% 17.5%',
        border: '217.2 32.6% 17.5%',
        popover: '222.2 84% 4.9%',
        primary: '210 40% 98%',
        secondary: '217.2 32.6% 17.5%',
        background: '222.2 84% 4.9%',
        foreground: '210 40% 98%',
        destructive: '0 62.8% 30.6%',
        cardForeground: '210 40% 98%',
        mutedForeground: '215 20.2% 65.1%',
        accentForeground: '210 40% 98%',
        popoverForeground: '210 40% 98%',
        primaryForeground: '222.2 47.4% 11.2%',
        secondaryForeground: '210 40% 98%',
        destructiveForeground: '210 40% 98%',
      },
    },
    advanced: {
      customCSS: '',
      customHead: '',
    },
  },
} satisfies Prisma.InputJsonObject

/** Settings stored by an old release may lack the sections added since. */
interface StoredConfig {
  version: string
  settings: {
    email?: unknown
    general: { ocr?: unknown }
  }
}

/**
 * Stores the settings a new instance starts with, and adds the sections an
 * instance from before them lacks.
 */
export async function migrateConfig(client: PrismaClient): Promise<void> {
  console.log('Checking for config migrations...')
  const save = (value: StoredConfig) =>
    client.config.update({
      where: { key: CONFIG_KEY },
      data: { value: value as unknown as Prisma.InputJsonObject },
    })

  const row = await client.config.findFirst({ where: { key: CONFIG_KEY } })
  if (!row) {
    console.log('No config found, creating default config...')
    // Another container that starts at the same moment may store them first.
    await client.config.createMany({
      data: { key: CONFIG_KEY, value: NEW_INSTANCE_CONFIG },
      skipDuplicates: true,
    })
    console.log('Created default config')
    return
  }

  const config = row.value as unknown as StoredConfig
  if (!config.settings.email) {
    config.settings.email = emailDefaults
    await save(config)
    console.log('Added disabled email settings; account access unchanged')
  }
  if (!config.settings.general.ocr) {
    config.settings.general.ocr = { enabled: true }
    config.version = '1.1.0'
    await save(config)
    console.log('Added OCR settings to config')
  }
  console.log('Config migrations completed successfully')
}
