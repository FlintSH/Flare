'use client'

import { type CSSProperties, useState } from 'react'

import {
  Download,
  FileCode,
  FileImage,
  InfoIcon,
  Link2,
  Lock,
  Moon,
  Sun,
} from 'lucide-react'

import { SamplePicture } from '@/components/embeds/sample-media'
import { Icons } from '@/components/shared/icons'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'

import type { AppearanceDocument } from '@/lib/customization/schema'
import { showsShareFooter } from '@/lib/customization/sharing'
import { paletteVariables } from '@/lib/customization/theme'
import { cn } from '@/lib/utils'

const previewToggleClassName =
  'h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground [&_svg]:size-3.5'

type Theme = AppearanceDocument['theme']
type Sharing = AppearanceDocument['sharing']

function previewVariables(theme: Theme, mode: 'light' | 'dark') {
  return {
    ...paletteVariables(theme[mode]),
    '--radius': `${theme.radius}rem`,
    fontFamily:
      theme.font === 'mono'
        ? 'ui-monospace, monospace'
        : theme.font === 'system'
          ? 'system-ui, sans-serif'
          : 'var(--font-inter)',
  } as CSSProperties
}

function backgroundStyle(background: Theme['background']): CSSProperties {
  return {
    // Silk (glow) is the page-light class, the same as the real page.
    backgroundImage:
      background === 'grid'
        ? 'linear-gradient(hsl(var(--border) / .28) 1px, transparent 1px),linear-gradient(90deg,hsl(var(--border) / .28) 1px,transparent 1px)'
        : undefined,
    backgroundSize: background === 'grid' ? '24px 24px' : undefined,
  }
}

export function AppearancePreview({
  document,
  creditsFooter,
  mode,
  onModeChange,
  protectedPreview,
  onProtectedChange,
}: {
  document: AppearanceDocument
  /** The instance's saved Show credits footer setting. */
  creditsFooter: boolean
  mode: 'light' | 'dark'
  onModeChange: (mode: 'light' | 'dark') => void
  protectedPreview: boolean
  onProtectedChange: (value: boolean) => void
}) {
  const { brand, theme, sharing } = document
  const [codePreview, setCodePreview] = useState(false)

  const logo =
    mode === 'light'
      ? brand.logoLight || brand.logoDark
      : brand.logoDark || brand.logoLight
  const variables = previewVariables(theme, mode)

  return (
    <section className="space-y-4" aria-label="Appearance preview">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="font-medium text-sm">Preview of your draft</h2>
        </div>
        {/* The app's segmented style: no track, the selected mode filled. */}
        <ModeToggle mode={mode} onModeChange={onModeChange} />
      </div>
      {/* The mode class scopes the derived colours and glass to the
          previewed mode, whatever mode the studio itself is in. */}
      <div
        className={cn(
          'rounded-2xl border shadow-xl shadow-black/10 overflow-hidden',
          mode
        )}
        style={variables}
      >
        <div className="bg-muted text-muted-foreground border-b px-4 py-3 flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-muted-foreground/30" />
          <span className="h-2 w-2 rounded-full bg-muted-foreground/30" />
          <span className="h-2 w-2 rounded-full bg-muted-foreground/30" />
          <span className="ml-4 text-[10px] font-mono truncate">
            {brand.name.toLowerCase().replace(/[^a-z0-9]/g, '') || 'your'}
            .example / screenshot
          </span>
        </div>
        <div
          className={cn(
            'relative min-h-[400px] bg-background text-foreground overflow-hidden',
            theme.background === 'glow' && 'page-light'
          )}
          data-mode={mode}
          style={backgroundStyle(theme.background)}
        >
          <div className="flex items-center justify-between p-5 gap-3">
            <span className="flex items-center gap-2 min-w-0">
              {logo ? (
                <img src={logo} alt="" className="h-6 w-6 object-contain" />
              ) : (
                <Icons.logo className="h-5 w-5 shrink-0" />
              )}
              <span className="font-bold text-sm truncate">{brand.name}</span>
            </span>
            {sharing.showUploader &&
              !protectedPreview &&
              sharing.defaultStyle !== 'delivery' && (
                <span className="flex items-center gap-1.5 text-[10px] text-muted-foreground whitespace-nowrap">
                  <span className="w-5 h-5 rounded-full bg-primary/15 flex items-center justify-center text-foreground">
                    Y
                  </span>
                  Uploaded by you
                </span>
              )}
          </div>
          <div className="p-5 pt-2">
            {protectedPreview ? (
              <ProtectedSample radius={theme.radius} />
            ) : (
              <SampleFile
                sharing={sharing}
                radius={theme.radius}
                codePreview={codePreview}
              />
            )}
          </div>
          {showsShareFooter(document, creditsFooter) && (
            <p className="text-[10px] text-muted-foreground text-center px-5 pb-5">
              {brand.footerText}
            </p>
          )}
        </div>
      </div>
      {/* Two matching toggles. The row's negative margin cancels their
          padding, so the labels line up with the preview's edges. */}
      <div className="-mx-2 flex items-center justify-between gap-3">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={previewToggleClassName}
          onClick={() => {
            setCodePreview(!codePreview)
            onProtectedChange(false)
          }}
        >
          <FileImage aria-hidden="true" />
          {codePreview ? 'Preview image' : 'Preview code'}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={previewToggleClassName}
          aria-pressed={protectedPreview}
          onClick={() => onProtectedChange(!protectedPreview)}
        >
          <Lock aria-hidden="true" />
          {protectedPreview ? 'Show image' : 'Preview protected state'}
        </Button>
      </div>
      {!theme.enabled && (
        <Alert variant="info" role="status">
          <InfoIcon aria-hidden="true" />
          <AlertDescription>
            The preview uses the studio palette. Turn on Use studio theme to
            publish it. Custom CSS stays active on your live instance.
          </AlertDescription>
        </Alert>
      )}
    </section>
  )
}

function ModeToggle({
  mode,
  onModeChange,
}: {
  mode: 'light' | 'dark'
  onModeChange: (mode: 'light' | 'dark') => void
}) {
  return (
    <div className="flex gap-0.5 rounded-lg glass-track p-0.5">
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className={cn(
          'h-7 w-7',
          mode === 'light' ? 'glass-lens' : 'text-muted-foreground'
        )}
        aria-label="Preview light theme"
        aria-pressed={mode === 'light'}
        onClick={() => onModeChange('light')}
      >
        <Sun className="h-4 w-4" />
      </Button>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className={cn(
          'h-7 w-7',
          mode === 'dark' ? 'glass-lens' : 'text-muted-foreground'
        )}
        aria-label="Preview dark theme"
        aria-pressed={mode === 'dark'}
        onClick={() => onModeChange('dark')}
      >
        <Moon className="h-4 w-4" />
      </Button>
    </div>
  )
}

function ProtectedSample({ radius }: { radius: number }) {
  return (
    <div
      className="relative border glass glass-rim p-8 text-center space-y-4 mt-6"
      style={{ borderRadius: `${radius}rem` }}
    >
      <Lock className="h-7 w-7 mx-auto text-muted-foreground" />
      <p className="text-sm font-medium">Password protected file</p>
      <p className="text-xs text-muted-foreground">
        Enter a password to access this file.
      </p>
      <div className="rounded-md border text-xs text-left p-3 text-muted-foreground">
        Enter password
      </div>
      <div className="bg-primary text-primary-foreground rounded-md py-2 text-xs">
        Access file
      </div>
    </div>
  )
}

function SampleFile({
  sharing,
  radius,
  codePreview,
}: {
  sharing: Sharing
  radius: number
  codePreview: boolean
}) {
  // As on the live share page: the file's icon, name and facts
  // with the actions beside them, then the preview. Download is
  // the filled primary action; the others are outline icons.
  return (
    <div
      className={
        sharing.defaultStyle === 'minimal'
          ? ''
          : 'relative border glass glass-rim overflow-hidden'
      }
      style={{ borderRadius: `${radius}rem` }}
    >
      <div
        className={cn(
          'space-y-2',
          sharing.defaultStyle === 'minimal' ? 'pb-3' : 'border-b p-3'
        )}
      >
        {sharing.defaultStyle === 'delivery' && (
          <div className="flex items-center justify-between gap-2 text-[9px] text-muted-foreground">
            <span className="uppercase tracking-widest">A file for you</span>
            {sharing.showUploader && <span>Uploaded by you</span>}
          </div>
        )}
        <SampleFileRow sharing={sharing} codePreview={codePreview} />
      </div>
      <div
        className={
          sharing.defaultStyle === 'minimal' ? 'overflow-hidden border' : ''
        }
        style={
          sharing.defaultStyle === 'minimal'
            ? { borderRadius: `${radius}rem` }
            : undefined
        }
      >
        <SampleBody imageFit={sharing.imageFit} codePreview={codePreview} />
      </div>
    </div>
  )
}

function SampleFileRow({
  sharing,
  codePreview,
}: {
  sharing: Sharing
  codePreview: boolean
}) {
  const sampleName = codePreview ? 'hello-world.ts' : 'a-little-inspiration.png'
  const sampleType = codePreview ? 'TypeScript' : 'PNG image'
  const sampleSize = codePreview ? '240 B' : '1.8 MB'
  return (
    <div className="flex items-center gap-2.5">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center glass-raised rounded-md border">
        {codePreview ? (
          <FileCode className="h-4 w-4" />
        ) : (
          <FileImage className="h-4 w-4" />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs font-semibold">
          {sharing.showFilename ? sampleName : sampleType}
        </span>
        {(sharing.showFilename || sharing.showSize || sharing.showExpiry) && (
          <span className="block truncate text-[10px] text-muted-foreground">
            {[
              sharing.showFilename && sampleType,
              sharing.showSize && sampleSize,
              // The sample stands for a file with a scheduled
              // expiration, so the switch has something to show.
              sharing.showExpiry && 'Expires in 3 days',
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        )}
      </span>
      <span className="flex shrink-0 items-center gap-1.5">
        <span className="flex items-center gap-1.5 rounded-md border border-primary bg-primary px-2.5 py-1.5 text-[10px] text-primary-foreground">
          <Download className="h-3 w-3" />
          Download
        </span>
        <span className="flex h-[26px] w-[26px] items-center justify-center rounded-md border">
          <Link2 className="h-3 w-3" />
        </span>
      </span>
    </div>
  )
}

function SampleBody({
  imageFit,
  codePreview,
}: {
  imageFit: Sharing['imageFit']
  codePreview: boolean
}) {
  if (codePreview)
    return (
      <pre className="h-40 overflow-auto p-4 text-[11px] leading-6 text-foreground sm:h-48">
        <code>
          {
            '// A little room for your ideas\n\nconst space = {\n  name: "My Flare",\n  madeFor: "you",\n}\n\nexport default space'
          }
        </code>
      </pre>
    )
  // The picture sits on a stage, as on the live page.
  return (
    <div className={cn('bg-muted/60', imageFit === 'contain' && 'px-8')}>
      <SamplePicture className="h-40 rounded-none sm:h-48" />
    </div>
  )
}
