import {
  type CSSProperties,
  type FormEvent,
  useEffect,
  useEffectEvent,
  useId,
  useState,
} from 'react'

import { ArrowRight, Check, ImageIcon, Loader2 } from 'lucide-react'

import { Icons } from '@/components/shared/icons'
import {
  SetupActions,
  setupPrimaryActionClassName,
  setupSecondaryActionClassName,
} from '@/components/shared/setup-actions'
import { SetupOption } from '@/components/shared/setup-option'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup } from '@/components/ui/radio-group'

import { RefusedRequest, apiRequest } from '@/lib/client/request'
import { DARK_PALETTE } from '@/lib/customization/defaults'
import {
  type AppearanceDocument,
  type CustomizationState,
  appearanceDocumentSchema,
} from '@/lib/customization/schema'
import { paletteVariables } from '@/lib/customization/theme'
import {
  SETUP_APPEARANCE_PRESETS,
  type SetupAppearancePreset,
  createSetupAppearance,
} from '@/lib/setup/appearance'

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
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)

  const skip = useEffectEvent(onSkip)

  useEffect(() => {
    const controller = new AbortController()
    apiRequest<CustomizationState>('/api/customization', {
      signal: controller.signal,
      fallback: 'Couldn’t load appearance settings. Try again.',
    }).then(
      (current) => {
        // Made in Settings after this page loaded; saving would replace it.
        if (current.draft || current.published.theme.enabled) {
          skip()
          return
        }
        setSettings(current)
        setName(current.published.brand.name)
        setTagline(current.published.brand.tagline)
      },
      (cause: Error) => {
        if (!controller.signal.aborted) setError(cause.message)
      }
    )
    return () => controller.abort()
  }, [])

  const document = settings
    ? createSetupAppearance(settings.published, { name, tagline, preset })
    : null
  const locked = saving || conflict

  function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!settings || !document || locked) return
    const parsed = appearanceDocumentSchema.safeParse(document)
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message || 'Check your appearance.')
      return
    }
    setSaving(true)
    setError('')
    apiRequest('/api/customization', {
      body: {
        action: 'publish',
        revision: settings.revision,
        document: parsed.data,
      },
      fallback: 'Couldn’t save appearance settings. Try again.',
    })
      .then(onComplete, (cause: Error) => {
        const changed = cause instanceof RefusedRequest && cause.status === 409
        setConflict(changed)
        setError(
          changed
            ? 'Appearance changed in another tab. Reload and review your choices before saving.'
            : cause.message
        )
      })
      .finally(() => setSaving(false))
  }

  return (
    <form onSubmit={publish} className="space-y-6">
      <Card className="overflow-hidden">
        <CardContent className="space-y-6 pt-4 sm:pt-6">
          {error && (
            <Alert variant="destructive">
              <AlertTitle>Appearance needs your attention</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
              {(conflict || !settings) && (
                <Button
                  type="button"
                  variant="outline"
                  className="mt-3"
                  onClick={() => window.location.reload()}
                >
                  {conflict ? 'Reload' : 'Try again'}
                </Button>
              )}
            </Alert>
          )}
          {!settings && !error && (
            <div
              className="flex items-center gap-2 py-8 text-sm text-muted-foreground"
              role="status"
            >
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading your appearance…
            </div>
          )}
          {document && (
            <div className="grid items-start gap-6 lg:grid-cols-[1fr_0.9fr]">
              <AppearanceFields
                id={id}
                name={name}
                onNameChange={setName}
                tagline={tagline}
                onTaglineChange={setTagline}
                preset={preset}
                onPresetChange={setPreset}
                locked={locked}
              />
              <AppearancePreview document={document} name={name} />
            </div>
          )}
        </CardContent>
      </Card>
      <AppearanceActions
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
  locked,
}: {
  id: string
  name: string
  onNameChange: (name: string) => void
  tagline: string
  onTaglineChange: (tagline: string) => void
  preset: SetupAppearancePreset
  onPresetChange: (preset: SetupAppearancePreset) => void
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
        <p className="text-xs text-muted-foreground">Shown on shared files.</p>
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${id}-tagline`}>Tagline</Label>
        <Input
          id={`${id}-tagline`}
          value={tagline}
          onChange={(event) => onTaglineChange(event.target.value)}
          maxLength={180}
          disabled={locked}
        />
        <p className="text-xs text-muted-foreground">
          Shown in search results and some link previews.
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
}: {
  document: AppearanceDocument
  name: string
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
          <span className="ml-auto text-xs text-muted-foreground">
            Your Flare
          </span>
        </div>
        <div className="space-y-6 p-5">
          <div className="flex items-center gap-2.5">
            <Icons.logo className="h-6 w-6 shrink-0" />
            <span className="break-words font-bold min-w-0">
              {name.trim() || 'Flare'}
            </span>
          </div>
          <div className="rounded-lg border bg-card p-3">
            <div className="flex h-24 items-center justify-center rounded-md bg-primary/10 text-primary">
              <ImageIcon className="h-9 w-9" strokeWidth={1.25} />
            </div>
            <div className="flex items-center justify-between gap-2 pt-3 text-xs">
              <span className="truncate">mountain-trail.png</span>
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
        Choose Save and continue to publish. Edit logos and share pages in
        Settings → Appearance.
      </p>
    </div>
  )
}

function AppearanceActions({
  saving,
  canSave,
  onSkip,
}: {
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
        Set up appearance later
      </Button>
      <Button
        type="submit"
        disabled={!canSave}
        className={setupPrimaryActionClassName}
      >
        {saving ? (
          <>
            <Loader2 className="animate-spin" />
            Saving appearance…
          </>
        ) : (
          <>
            Save and continue
            <ArrowRight />
          </>
        )}
      </Button>
    </SetupActions>
  )
}
