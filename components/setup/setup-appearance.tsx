'use client'

import {
  type CSSProperties,
  type FormEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'

import Link from 'next/link'

import { ArrowRight, Check, ImageIcon, InfoIcon, Loader2 } from 'lucide-react'

import { Icons } from '@/components/shared/icons'
import {
  SetupActions,
  setupPrimaryActionClassName,
  setupSecondaryActionClassName,
} from '@/components/shared/setup-actions'
import { SetupOption } from '@/components/shared/setup-option'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup } from '@/components/ui/radio-group'

import { apiRequest } from '@/lib/client/request'
import {
  type AppearanceDocument,
  type CustomizationState,
  DARK_PALETTE,
  appearanceDocumentSchema,
  customizationSchema,
} from '@/lib/customization/schema'
import { paletteVariables } from '@/lib/customization/theme'
import {
  SETUP_APPEARANCE_PRESETS,
  type SetupAppearancePreset,
  createSetupAppearance,
} from '@/lib/setup/appearance'

type LoadResult =
  { ok: true; settings: CustomizationState } | { ok: false; message: string }

type SaveResult =
  | { ok: true; settings: CustomizationState }
  | { ok: false; conflict: boolean; message: string }

async function loadCustomization(signal?: AbortSignal): Promise<LoadResult> {
  try {
    const data = await apiRequest<unknown>('/api/customization', {
      signal,
      fallback: 'Unable to load your appearance.',
    })
    return { ok: true, settings: customizationSchema.parse(data) }
  } catch (cause) {
    return {
      ok: false,
      message:
        cause instanceof Error ? cause.message : 'Unable to load appearance.',
    }
  }
}

async function publishAppearance(
  revision: CustomizationState['revision'],
  document: AppearanceDocument
): Promise<SaveResult> {
  let conflict = false
  try {
    const response = await fetch('/api/customization', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'publish', revision, document }),
    })
    const body = await response.json()
    if (response.status === 409) {
      conflict = true
      throw new Error(
        'Appearance changed in another tab. Reload the latest appearance, then review your choices before saving.'
      )
    }
    if (!response.ok)
      throw new Error(body.error || 'Unable to save your appearance.')
    return { ok: true, settings: customizationSchema.parse(body.data) }
  } catch (cause) {
    return {
      ok: false,
      conflict,
      message:
        cause instanceof Error ? cause.message : 'Unable to save appearance.',
    }
  }
}

function previewStyle(document: AppearanceDocument): CSSProperties {
  return {
    ...paletteVariables(
      document.theme.enabled ? document.theme.dark : DARK_PALETTE
    ),
    '--radius': `${document.theme.radius}rem`,
    fontFamily:
      document.theme.font === 'mono'
        ? 'ui-monospace, monospace'
        : document.theme.font === 'system'
          ? 'system-ui, sans-serif'
          : 'var(--font-inter)',
  } as CSSProperties
}

export function SetupAppearance({
  onComplete,
  onSkip,
}: {
  onComplete: () => void
  onSkip: () => void
}) {
  const id = useId()
  const [settings, setSettings] = useState<CustomizationState | null>(null)
  const [name, setName] = useState('')
  const [tagline, setTagline] = useState('')
  const [preset, setPreset] = useState<SetupAppearancePreset>('flare')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const submitting = useRef(false)

  const applyLoad = (result: LoadResult) => {
    if (result.ok) {
      const current = result.settings
      setSettings(current)
      setName(current.published.brand.name)
      setTagline(current.published.brand.tagline)
      setPreset(current.published.theme.enabled ? 'current' : 'flare')
      setConflict(false)
    } else {
      setError(result.message)
    }
    setLoading(false)
  }

  function load() {
    setLoading(true)
    setError('')
    void loadCustomization().then(applyLoad)
  }

  // The first load starts in the loading state, so it only applies the result.
  useEffect(() => {
    const controller = new AbortController()
    void loadCustomization(controller.signal).then((result) => {
      if (!controller.signal.aborted) applyLoad(result)
    })
    return () => controller.abort()
  }, [])

  const document = settings
    ? createSetupAppearance(settings.published, { name, tagline, preset })
    : null
  const locked = loading || saving || conflict || !!settings?.draft

  function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!settings || !document || locked || submitting.current) return
    const parsed = appearanceDocumentSchema.safeParse(document)
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message || 'Check your appearance.')
      return
    }
    submitting.current = true
    setSaving(true)
    setError('')
    void publishAppearance(settings.revision, parsed.data)
      .then((result) => {
        if (result.ok) {
          setSettings(result.settings)
          onComplete()
          return
        }
        if (result.conflict) setConflict(true)
        setError(result.message)
      })
      .finally(() => {
        submitting.current = false
        setSaving(false)
      })
  }

  return (
    <form onSubmit={publish} className="space-y-6">
      <Card className="overflow-hidden">
        <CardHeader>
          <CardTitle>Your name. Your style.</CardTitle>
          <CardDescription>
            A few personal touches to make this space feel like yours.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {error && (
            <LoadErrorAlert
              error={error}
              conflict={conflict}
              canRetry={conflict || !settings}
              loading={loading}
              onReload={load}
            />
          )}
          {loading && (
            <div
              className="flex items-center gap-2 py-8 text-sm text-muted-foreground"
              role="status"
            >
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading your appearance…
            </div>
          )}
          {settings?.draft && (
            <DraftNotice disabled={loading || saving} onReload={load} />
          )}
          {settings && document && !loading && (
            <div className="grid items-start gap-6 lg:grid-cols-[1fr_0.9fr]">
              <AppearanceFields
                id={id}
                name={name}
                onNameChange={setName}
                tagline={tagline}
                onTaglineChange={setTagline}
                preset={preset}
                onPresetChange={setPreset}
                showCurrent={settings.published.theme.enabled}
                locked={locked}
              />
              <AppearancePreview
                document={document}
                name={name}
                tagline={tagline}
              />
            </div>
          )}
        </CardContent>
      </Card>
      <AppearanceActions
        hasDraft={!!settings?.draft}
        saving={saving}
        canSave={!!document && !locked && !!name.trim()}
        onSkip={onSkip}
      />
    </form>
  )
}

function AppearanceFields({
  id,
  name,
  onNameChange,
  tagline,
  onTaglineChange,
  preset,
  onPresetChange,
  showCurrent,
  locked,
}: {
  id: string
  name: string
  onNameChange: (name: string) => void
  tagline: string
  onTaglineChange: (tagline: string) => void
  preset: SetupAppearancePreset
  onPresetChange: (preset: SetupAppearancePreset) => void
  showCurrent: boolean
  locked: boolean
}) {
  return (
    <div className="min-w-0 space-y-6">
      <div className="space-y-2">
        <Label htmlFor={`${id}-name`}>Instance name</Label>
        <Input
          id={`${id}-name`}
          value={name}
          onChange={(event) => onNameChange(event.target.value)}
          placeholder="Flare"
          required
          maxLength={60}
          disabled={locked}
          autoComplete="organization"
        />
        <p className="text-xs text-muted-foreground">
          The name people see when you share a file.
        </p>
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${id}-tagline`}>Tagline</Label>
        <Input
          id={`${id}-tagline`}
          value={tagline}
          onChange={(event) => onTaglineChange(event.target.value)}
          placeholder="A home for everything worth sharing."
          maxLength={180}
          disabled={locked}
        />
        <p className="text-xs text-muted-foreground">
          A short introduction, if you want one.
        </p>
      </div>
      <div className="space-y-3">
        <Label id={`${id}-presets`}>Choose a starting look</Label>
        <RadioGroup
          value={preset}
          onValueChange={(value) =>
            onPresetChange(value as SetupAppearancePreset)
          }
          disabled={locked}
          aria-labelledby={`${id}-presets`}
          className="grid-cols-2 gap-3"
        >
          {showCurrent && (
            <SetupOption
              id={`${id}-current`}
              value="current"
              selected={preset === 'current'}
              title="Current appearance"
              description="Keep the theme you have already published."
              className="col-span-2"
            />
          )}
          {SETUP_APPEARANCE_PRESETS.map((option) => (
            <SetupOption
              key={option.id}
              id={`${id}-${option.id}`}
              value={option.id}
              selected={preset === option.id}
              visual={
                <span
                  className="flex h-9 items-center gap-1.5 overflow-hidden rounded-md px-3"
                  style={{ backgroundColor: option.background }}
                  aria-hidden="true"
                >
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: option.accent }}
                  />
                  <span
                    className="h-1.5 w-10 rounded-full opacity-60"
                    style={{ backgroundColor: option.accent }}
                  />
                </span>
              }
              title={option.name}
              description={option.description}
            />
          ))}
        </RadioGroup>
      </div>
    </div>
  )
}

function AppearancePreview({
  document,
  name,
  tagline,
}: {
  document: AppearanceDocument
  name: string
  tagline: string
}) {
  return (
    <div className="min-w-0 space-y-3 lg:sticky lg:top-6">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>Live preview</span>
        <span>Dark appearance</span>
      </div>
      <div
        data-setup-appearance-preview
        style={previewStyle(document)}
        className="overflow-hidden rounded-xl border bg-background text-foreground shadow-lg"
      >
        <div className="flex items-center gap-2 border-b bg-muted/50 px-4 py-3">
          <span className="h-2 w-2 rounded-full bg-muted-foreground/40" />
          <span className="h-2 w-2 rounded-full bg-muted-foreground/40" />
          <span className="h-2 w-2 rounded-full bg-muted-foreground/40" />
          <span className="ml-auto text-[10px] text-muted-foreground">
            Your Flare
          </span>
        </div>
        <div className="space-y-6 p-5">
          <div className="flex items-center gap-2.5">
            {document.brand.logoDark || document.brand.logoLight ? (
              <img
                src={document.brand.logoDark || document.brand.logoLight}
                alt=""
                className="h-6 w-6 shrink-0 object-contain"
              />
            ) : (
              <Icons.logo className="h-6 w-6 shrink-0" />
            )}
            <span className="break-words font-bold min-w-0">
              {name.trim() || 'Flare'}
            </span>
          </div>
          <div className="space-y-2">
            <p className="text-xl font-semibold tracking-tight">
              Good things belong here.
            </p>
            <p className="min-h-8 break-words text-xs leading-relaxed text-muted-foreground">
              {tagline.trim() || 'A home for everything worth sharing.'}
            </p>
          </div>
          <div className="rounded-lg border bg-card p-3">
            <div className="flex h-24 items-center justify-center rounded-md bg-primary/10 text-primary">
              <ImageIcon className="h-9 w-9" strokeWidth={1.25} />
            </div>
            <div className="flex items-center justify-between gap-2 pt-3 text-[11px]">
              <span className="truncate">something-worth-sharing.png</span>
              <span className="flex shrink-0 items-center gap-1 text-muted-foreground">
                <Check className="h-3 w-3" /> Ready
              </span>
            </div>
          </div>
          <div className="flex items-center justify-center gap-2 rounded-md bg-primary px-3 py-2.5 text-xs font-medium text-primary-foreground">
            Share something <ArrowRight className="h-3 w-3" />
          </div>
        </div>
      </div>
      <p className="text-pretty text-xs leading-relaxed text-muted-foreground">
        Try a look here. It goes live when you save and continue. Logos, share
        pages, and every detail can be customized later.
      </p>
    </div>
  )
}

function LoadErrorAlert({
  error,
  conflict,
  canRetry,
  loading,
  onReload,
}: {
  error: string
  conflict: boolean
  canRetry: boolean
  loading: boolean
  onReload: () => void
}) {
  return (
    <Alert variant="destructive">
      <AlertTitle>Appearance needs your attention</AlertTitle>
      <AlertDescription>{error}</AlertDescription>
      {canRetry && (
        <Button
          type="button"
          variant="outline"
          className="mt-3"
          disabled={loading}
          onClick={onReload}
        >
          {conflict ? 'Reload latest appearance' : 'Try again'}
        </Button>
      )}
    </Alert>
  )
}

function DraftNotice({
  disabled,
  onReload,
}: {
  disabled: boolean
  onReload: () => void
}) {
  return (
    <Alert variant="info" role="status">
      <InfoIcon aria-hidden="true" />
      <AlertTitle>You already have an appearance draft</AlertTitle>
      <AlertDescription>
        Continue with your published appearance to keep that draft intact. You
        can review and publish it in the appearance studio.
      </AlertDescription>
      <div className="mt-3 flex flex-wrap gap-3">
        <Button asChild variant="outline" size="sm">
          <Link
            href="/dashboard/settings?section=appearance"
            target="_blank"
            rel="noreferrer"
          >
            Review existing draft
          </Link>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          onClick={onReload}
        >
          Reload appearance
        </Button>
      </div>
    </Alert>
  )
}

function AppearanceActions({
  hasDraft,
  saving,
  canSave,
  onSkip,
}: {
  hasDraft: boolean
  saving: boolean
  canSave: boolean
  onSkip: () => void
}) {
  return (
    <SetupActions>
      <Button
        type="button"
        variant="outline"
        onClick={onSkip}
        disabled={saving}
        className={setupSecondaryActionClassName}
      >
        {hasDraft ? 'Keep published appearance' : 'Set up appearance later'}
      </Button>
      <Button
        type="submit"
        disabled={!canSave}
        className={setupPrimaryActionClassName}
      >
        {saving ? (
          <>
            <Loader2 className="animate-spin" aria-hidden="true" />
            Saving appearance…
          </>
        ) : (
          <>
            Save and continue
            <ArrowRight aria-hidden="true" />
          </>
        )}
      </Button>
    </SetupActions>
  )
}
