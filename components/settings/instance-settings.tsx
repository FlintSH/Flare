import {
  type ComponentProps,
  type ReactNode,
  Suspense,
  createContext,
  lazy,
  useContext,
  useEffect,
  useId,
  useState,
} from 'react'

import type { SettingsPageData } from '@/client/bootstrap'
import type { BuildInfo } from '@/types/dto/updates'
import { deepEqual } from 'fast-equals'
import {
  ArrowUpRight,
  BookOpen,
  Code,
  FileCode,
  Github,
  HardDrive,
  Heart,
  InfoIcon,
  type LucideIcon,
  Mail,
  Palette,
  Save,
  Settings2,
  ShieldCheck,
  Trash2,
  Upload,
  Wrench,
  XCircle,
} from 'lucide-react'
import { useTheme } from 'next-themes'

import { CustomizationStudio } from '@/components/customization/customization-studio'
import { EmailSettings } from '@/components/email/email-settings'
import { CopyButton } from '@/components/integrations/copy-button'
import {
  PreferencesPanel,
  PreferencesShell,
} from '@/components/preferences/preferences-shell'
import type { CodeFieldProps } from '@/components/settings/code-field'
import { InstanceVersion } from '@/components/settings/instance-version'
import { Maintenance } from '@/components/settings/maintenance'
import { SearchIndexing } from '@/components/settings/search-indexing'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { numberFieldClassName } from '@/components/shared/form-styles'
import { Icons } from '@/components/shared/icons'
import { SaveBar } from '@/components/shared/save-bar'
import {
  ChangeIndicator,
  SwitchRow,
  changedFieldClassName,
} from '@/components/shared/switch-row'
import { ThemeCustomizer } from '@/components/theme/theme-customizer'
import { Alert, AlertDescription } from '@/components/ui/alert'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'

import { LOCAL_SIGN_IN_PATH } from '@/lib/auth/sign-in'
import { apiRequest, errorMessage } from '@/lib/client/request'
import type { FlareConfig } from '@/lib/config'
import {
  FAVICON_TYPE,
  faviconProblem,
  faviconUrl,
} from '@/lib/customization/favicon'
import { CLASSIC_PALETTE } from '@/lib/customization/legacy-palette'
import type { CustomizationState } from '@/lib/customization/schema'
import { getDocumentationUrl } from '@/lib/documentation'
import { reachableFromCloud } from '@/lib/mcp/clients'
import { CUSTOM_STYLES_PERMISSION } from '@/lib/permissions/settings'
import { SETTINGS_SECTIONS } from '@/lib/preferences/navigation'
import Link from '@/lib/router/link'
import { useRouter } from '@/lib/router/navigation'
import { EXPORT_LIFETIME_CHOICES } from '@/lib/users/export-shared'
import { cn } from '@/lib/utils'
import { type PathTo, readPath, withValue } from '@/lib/utils/path'

import { toastError } from '@/hooks/toast-error'
import { newIntentHref } from '@/hooks/use-new-intent'
import { usePermissions } from '@/hooks/use-permissions'
import { usePreferenceSection } from '@/hooks/use-preference-section'
import { toast } from '@/hooks/use-toast'

type Settings = FlareConfig['settings']

/** A setting's dotted path; with `Value`, only settings of that type. */
type SettingPath<Value = unknown> = PathTo<
  Omit<Settings, 'customization' | 'email'>,
  Value
>

const textLinkClassName =
  'rounded-sm font-medium text-primary underline underline-offset-4'

function HandbookLink({
  href,
  children,
}: {
  href: string
  children: ReactNode
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        'inline-flex items-center gap-1 text-sm',
        textLinkClassName
      )}
    >
      {children}
      <ArrowUpRight className="h-4 w-4" />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  )
}

/** The parts of `next` that differ from `previous`, or undefined for none. */
function changedFields(previous: unknown, next: unknown): unknown {
  if (deepEqual(previous, next)) return undefined
  if (!next || typeof next !== 'object' || Array.isArray(next)) return next
  const before = (previous ?? {}) as Record<string, unknown>
  return Object.fromEntries(
    Object.entries(next)
      .map(([key, value]) => [key, changedFields(before[key], value)])
      .filter(([, value]) => value !== undefined)
  )
}

/** What every settings card reads and changes. */
type SettingsForm = {
  can: ReturnType<typeof usePermissions>['can']
  values: Settings
  saved: Settings
  inviteAccess: Pick<
    ComponentProps<typeof SwitchRow>,
    'checked' | 'changed' | 'onCheckedChange'
  >
  change: (path: SettingPath, value: unknown) => void
  isChanged: (path: SettingPath) => boolean
}

const SettingsContext = createContext<SettingsForm | null>(null)

function useSettingsForm() {
  const form = useContext(SettingsContext)
  if (!form)
    throw new Error('Settings fields require an instance settings form')
  return form
}

/** The settings sections, each marked when it has unsaved changes. */
function settingsSections(
  isChanged: SettingsForm['isChanged'],
  changes: { inviteAccessChanged: boolean; appearanceDirty: boolean }
) {
  const changed = (...keys: (keyof Settings['general'])[]) =>
    keys.some((key) => isChanged(`general.${key}`))
  return [
    {
      id: 'general',
      title: 'General',
      description: 'Version, search, credits',
      icon: Settings2,
      dirty: changed('ocr', 'visualSearch', 'credits'),
    },
    {
      id: 'access',
      title: 'Access',
      description: 'Registration, invites, SSO, MCP',
      icon: ShieldCheck,
      dirty:
        changes.inviteAccessChanged || changed('registrations', 'oidc', 'mcp'),
    },
    {
      id: 'storage',
      title: 'Storage',
      description: 'Provider, upload size, exports, quotas',
      icon: HardDrive,
      dirty: changed('storage'),
    },
    {
      id: 'appearance',
      title: 'Appearance',
      description: 'Branding, theme, share page, CSS',
      icon: Palette,
      dirty: changes.appearanceDirty,
    },
    {
      id: 'email',
      title: 'Email',
      description: 'Password recovery, verification',
      icon: Mail,
      dirty: false,
    },
    {
      id: 'maintenance',
      title: 'Maintenance',
      description: 'Storage integrity, queues, system checks',
      icon: Wrench,
      dirty: false,
    },
  ] as const
}

/** Uploads the chosen favicon, or removes the saved one, and returns its address. */
async function saveFavicon(file: File | null): Promise<string | null> {
  if (!file) {
    await apiRequest('/api/settings/favicon', {
      method: 'DELETE',
      fallback: 'Couldn’t remove the favicon.',
    })
    return null
  }
  const formData = new FormData()
  formData.append('file', file)
  const { url } = await apiRequest<{ url: string }>('/api/settings/favicon', {
    body: formData,
    fallback: 'Couldn’t upload the favicon.',
    whole: true,
  })
  return url
}

export function InstanceSettings({
  initialConfig,
  buildInfo,
  recovery,
  initialEveryoneCanInvite,
  publicAddress,
}: Omit<SettingsPageData, 'kind'>) {
  const { can } = usePermissions()
  // Without a configured address, agents can only be told the one in use.
  const mcpUrl = `${publicAddress ?? window.location.origin}/api/mcp`
  const [activeSection, setSection] = usePreferenceSection(SETTINGS_SECTIONS)
  const [studioDirty, setStudioDirty] = useState(false)
  // A save finishing after a reset would put the old classic colors back in
  // saved settings, so the two never run at once.
  const [themeResetting, setThemeResetting] = useState(false)
  const router = useRouter()
  const [saved, setSaved] = useState(initialConfig.settings)
  const [values, setValues] = useState(() =>
    structuredClone(initialConfig.settings)
  )
  // Saves outside the general PATCH update both copies, keeping unrelated edits.
  const applySaved = (update: (current: Settings) => Settings) => {
    setSaved(update)
    setValues(update)
  }
  const handleStudioStateChange = (customization: CustomizationState) =>
    applySaved((current) => ({ ...current, customization }))
  // The studio's theme reset also returns the classic colors to Flare's
  // defaults on the server. Show that here without a reload.
  const handleThemeReset = () =>
    applySaved((current) => ({
      ...current,
      appearance: {
        ...current.appearance,
        theme: 'dark',
        customColors: { ...CLASSIC_PALETTE },
      },
    }))
  const favicon = useFaviconDraft()
  const [isSaving, setIsSaving] = useState(false)
  // Stored on the Everyone role, not in the config document.
  const [savedEveryoneCanInvite, setSavedEveryoneCanInvite] = useState(
    initialEveryoneCanInvite
  )
  const [everyoneCanInvite, setEveryoneCanInvite] = useState(
    initialEveryoneCanInvite
  )
  const inviteAccessChanged = everyoneCanInvite !== savedEveryoneCanInvite

  const hasChanges =
    !deepEqual(saved, values) || favicon.draft !== null || inviteAccessChanged

  const saveChanges = async () => {
    const snapshot = structuredClone(values)
    let before = saved
    try {
      setIsSaving(true)
      if (favicon.draft) {
        // The upload or removal saved the favicon's address; record it, never
        // send it.
        const address = await saveFavicon(
          favicon.draft === 'removed' ? null : favicon.draft.file
        )
        const withFavicon = (current: Settings) =>
          withValue(current, 'appearance.favicon', address)
        snapshot.appearance.favicon = address
        before = withFavicon(before)
        applySaved(withFavicon)
        favicon.setDraft(null)
      }
      const settings = changedFields(before, snapshot)
      if (settings !== undefined) {
        await apiRequest('/api/settings', {
          method: 'PATCH',
          body: { settings },
          fallback: 'Try again.',
        })
        // Appearance publication and email own their own saves. Preserve any
        // changes they completed while the general settings request was running.
        setSaved((previous) => ({
          ...snapshot,
          customization: previous.customization,
          email: previous.email,
        }))
      }
      if (inviteAccessChanged) {
        const requested = everyoneCanInvite
        await apiRequest('/api/settings/invites', {
          method: 'PUT',
          body: { everyoneCanInvite: requested },
          fallback: 'Who can create invites wasn’t saved. Try again.',
        })
        setSavedEveryoneCanInvite(requested)
      }
      router.refresh()
      toast({
        title: 'Settings saved',
      })
    } catch (error) {
      toastError('Couldn’t save settings', errorMessage(error))
    }
    setIsSaving(false)
  }

  const discardChanges = () => {
    favicon.setDraft(null)
    setValues(structuredClone(saved))
    setEveryoneCanInvite(savedEveryoneCanInvite)

    toast({ title: 'Changes discarded' })
  }

  const isChanged = (path: SettingPath) =>
    !deepEqual(readPath(saved, path), readPath(values, path))
  const form: SettingsForm = {
    can,
    values,
    saved,
    change: (path, value) =>
      setValues((current) => withValue(current, path, value)),
    isChanged,
    inviteAccess: {
      checked: everyoneCanInvite,
      changed: inviteAccessChanged,
      onCheckedChange: setEveryoneCanInvite,
    },
  }

  const appearanceChanged =
    favicon.draft !== null || isChanged('appearance') || isChanged('advanced')
  const sections = settingsSections(isChanged, {
    inviteAccessChanged,
    appearanceDirty: studioDirty || appearanceChanged,
  })
  // The save bar leaves out the studio's own draft, which it doesn't save.
  const changedSections = sections.filter(
    ({ id, dirty }) => dirty && (id !== 'appearance' || appearanceChanged)
  )
  const busy = isSaving || themeResetting
  return (
    <SettingsContext value={form}>
      <PreferencesShell
        title="Settings"
        sections={sections}
        activeSection={activeSection}
        onSectionChange={setSection}
        actions={<DocumentationLink buildInfo={buildInfo} />}
        asideNote="Settings apply to everyone. For personal preferences, open Profile."
      >
        {recovery && activeSection !== 'appearance' && <RecoveryNotice />}
        <EditablePanel
          active={activeSection === 'general'}
          editable={can('settings.general')}
        >
          <InstanceInfoCard buildInfo={buildInfo} />
          <SearchCard />
          <CreditsCard />
        </EditablePanel>
        <EditablePanel
          active={activeSection === 'access'}
          editable={can('settings.security')}
        >
          <RegistrationCard />
          <InvitesCard />
          <SingleSignOnCard />
          <McpServerCard buildInfo={buildInfo} mcpUrl={mcpUrl} />
        </EditablePanel>
        <EditablePanel
          active={activeSection === 'storage'}
          editable={can('settings.storage')}
        >
          <FileStorageCard buildInfo={buildInfo} />
          <StorageQuotasCard />
        </EditablePanel>
        <PreferencesPanel active={activeSection === 'appearance'}>
          {can('appearance.manage') ? (
            <div>
              <div className="space-y-6" data-appearance-settings>
                <CustomizationStudio
                  initialState={initialConfig.settings.customization}
                  creditsFooter={saved.general.credits.showFooter}
                  recovery={recovery}
                  onStateChange={handleStudioStateChange}
                  onDirtyChange={setStudioDirty}
                  onThemeReset={handleThemeReset}
                  onThemeResetPending={setThemeResetting}
                  themeResetBlocked={isSaving}
                />
                <FaviconCard
                  favicon={favicon}
                  saved={values.appearance.favicon}
                  isSaving={isSaving}
                />
                <ClassicColors />
                <CustomStyles />
              </div>
            </div>
          ) : (
            <NoAccessNote area="appearance" />
          )}
        </PreferencesPanel>
        <PreferencesPanel active={activeSection === 'email'}>
          {can('settings.email') ? (
            <div>
              <EmailSettings />
            </div>
          ) : (
            <NoAccessNote area="email" />
          )}
        </PreferencesPanel>

        <PreferencesPanel active={activeSection === 'maintenance'}>
          <Maintenance
            active={activeSection === 'maintenance'}
            storageDirty={isChanged('general.storage')}
          />
        </PreferencesPanel>

        {/* Keep the actions in reach without covering the end of the form or footer. */}
        {hasChanges && (
          <SaveBar
            sticky
            role="status"
            tone="unsaved"
            title="Unsaved changes"
            description={changedSections.map(({ title }) => title).join(', ')}
            className="editor-save-bar mx-auto max-w-3xl"
          >
            <Button variant="outline" onClick={discardChanges} disabled={busy}>
              <XCircle />
              Discard
            </Button>
            <Button onClick={saveChanges} disabled={busy}>
              {isSaving ? <Icons.spinner className="animate-spin" /> : <Save />}
              {isSaving ? 'Saving…' : 'Save settings'}
            </Button>
          </SaveBar>
        )}
      </PreferencesShell>
    </SettingsContext>
  )
}

type FaviconDraft = ReturnType<typeof useFaviconDraft>

/** The unsaved favicon: a chosen file, or the saved one marked for removal. */
function useFaviconDraft() {
  const [draft, setDraft] = useState<
    { file: File; url: string } | 'removed' | null
  >(null)
  const previewUrl = draft && draft !== 'removed' ? draft.url : null

  useEffect(
    () => () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl)
    },
    [previewUrl]
  )

  return { draft, setDraft, previewUrl }
}

function DocumentationLink({ buildInfo }: { buildInfo: BuildInfo }) {
  return (
    <Button variant="outline" asChild>
      <a
        href={getDocumentationUrl(buildInfo)}
        target="_blank"
        rel="noopener noreferrer"
      >
        <BookOpen />
        Documentation
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    </Button>
  )
}

/** A switch for the setting at `path`. */
function SettingSwitch({
  path,
  ...row
}: {
  path: SettingPath<boolean>
} & Pick<ComponentProps<typeof SwitchRow>, 'label' | 'hint'>) {
  const { values, isChanged, change } = useSettingsForm()
  return (
    <SwitchRow
      {...row}
      changed={isChanged(path)}
      checked={Boolean(readPath(values, path))}
      onCheckedChange={(checked) => change(path, checked)}
    />
  )
}

/** A text field for the setting at `path`. */
function SettingInput({
  path,
  label,
  hint,
  ...input
}: {
  path: SettingPath<string>
  label: ReactNode
  hint?: ReactNode
} & Pick<ComponentProps<typeof Input>, 'type' | 'placeholder'>) {
  const id = useId()
  const { values, isChanged, change } = useSettingsForm()
  const changed = isChanged(path)
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex shrink-0 items-center gap-2">
        <Input
          {...input}
          id={id}
          value={String(readPath(values, path) ?? '')}
          onChange={(event) => change(path, event.target.value)}
          className={cn(changed && changedFieldClassName)}
        />
        {changed && <ChangeIndicator />}
      </div>
      {hint && (
        <p className="max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  )
}

function SettingSelect({
  path,
  options,
  disabled,
  placeholder,
  className,
  ...trigger
}: {
  path: SettingPath<string | number>
  options: { value: string | number; label: string }[]
  disabled?: boolean
  placeholder?: string
} & Pick<
  ComponentProps<typeof SelectTrigger>,
  'className' | 'aria-label' | 'aria-describedby' | 'id'
>) {
  const { values, isChanged, change } = useSettingsForm()
  const changed = isChanged(path)
  const value = readPath(values, path)
  return (
    <div className="flex shrink-0 items-center gap-2">
      <Select
        disabled={disabled}
        value={String(value)}
        onValueChange={(next) =>
          change(path, typeof value === 'number' ? Number(next) : next)
        }
      >
        <SelectTrigger
          {...trigger}
          className={cn(className, changed && changedFieldClassName)}
        >
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map(({ value, label }) => (
            <SelectItem key={value} value={String(value)}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {changed && <ChangeIndicator />}
    </div>
  )
}

/** A number with its unit, for the size at `path`. */
function SettingSize({
  path,
  label,
  units,
  disabled,
  ...input
}: {
  path: 'general.storage.maxUploadSize' | 'general.storage.quotas.default'
  label: string
  units: string[]
  disabled?: boolean
} & Pick<ComponentProps<typeof Input>, 'min' | 'placeholder'>) {
  const { values, isChanged, change } = useSettingsForm()
  const { value } = readPath(values, path) as { value: number }
  const valueChanged = isChanged(`${path}.value`)
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <div className="flex items-center gap-2">
        <Input
          {...input}
          aria-label={label}
          type="number"
          inputMode="numeric"
          disabled={disabled}
          value={value}
          onChange={(event) => {
            const next = Number.parseInt(event.target.value, 10)
            if (!Number.isNaN(next)) change(`${path}.value`, next)
          }}
          className={cn(
            numberFieldClassName,
            valueChanged && changedFieldClassName
          )}
        />
        {valueChanged && <ChangeIndicator />}
      </div>
      <SettingSelect
        path={`${path}.unit`}
        disabled={disabled}
        aria-label={`${label} unit`}
        className={numberFieldClassName}
        placeholder="Unit"
        options={units.map((unit) => ({ value: unit, label: unit }))}
      />
    </div>
  )
}

function SettingsCard({
  id,
  title,
  description,
  compact,
  children,
}: {
  id: string
  title: string
  description?: string
  compact?: boolean
  children: ReactNode
}) {
  return (
    <Card id={id} className="scroll-mt-28">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description && (
          <CardDescription className="text-pretty">
            {description}
          </CardDescription>
        )}
      </CardHeader>
      <CardContent className={compact ? 'space-y-4' : 'space-y-6'}>
        {children}
      </CardContent>
    </Card>
  )
}

function SearchCard() {
  const { can, saved } = useSettingsForm()
  const { ocr, visualSearch } = saved.general
  return (
    <SettingsCard id="image-search" title="Search">
      <SettingSwitch
        path="general.ocr.enabled"
        label="Read text in images"
        hint="Use text in uploaded images for search and tag rules."
      />
      <SettingSwitch
        path="general.visualSearch.enabled"
        label="Visual search"
        hint="Search images and videos by description, like “dog on a beach”. Runs on this server after a one-time 156 MB download."
      />
      <SearchIndexing
        canManage={can('settings.general')}
        saved={{ visualSearch: visualSearch.enabled, ocr: ocr.enabled }}
      />
    </SettingsCard>
  )
}

function CreditsCard() {
  return (
    <SettingsCard id="credits" title="Credits" compact>
      <SettingSwitch
        path="general.credits.showFooter"
        label="Show credits footer"
      />
      <Alert variant="info" role="status">
        <InfoIcon />
        <AlertDescription>
          If you hide credits, consider sponsoring Flare.
        </AlertDescription>
      </Alert>
    </SettingsCard>
  )
}

function InstanceInfoCard({ buildInfo }: { buildInfo: BuildInfo }) {
  return (
    <SettingsCard id="instance-information" title="Version" compact>
      <InstanceVersion buildInfo={buildInfo} />

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" asChild>
          <a
            href="https://github.com/FlintSH/flare"
            target="_blank"
            rel="noopener noreferrer"
          >
            <Github />
            View on GitHub
          </a>
        </Button>
        <Button variant="outline" size="sm" asChild>
          <a
            href="https://ko-fi.com/FlintSH"
            target="_blank"
            rel="noopener noreferrer"
          >
            <Heart />
            Sponsor
          </a>
        </Button>
      </div>
    </SettingsCard>
  )
}

function RegistrationCard() {
  const { values } = useSettingsForm()
  return (
    <SettingsCard id="registration" title="Registration">
      <SettingSwitch
        path="general.registrations.enabled"
        label="Allow registrations"
      />
      {!values.general.registrations.enabled && (
        <>
          <SettingInput
            path="general.registrations.disabledMessage"
            label="Registration disabled message"
            placeholder="Registrations are currently disabled"
            hint="Shown on the sign-in page."
          />
          <p className="max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground">
            People with an active invite link can still create an account.
          </p>
        </>
      )}
    </SettingsCard>
  )
}

function InvitesCard() {
  const { can, change, isChanged, values, inviteAccess } = useSettingsForm()
  return (
    <SettingsCard id="invites" title="Invites">
      <SwitchRow
        label="Let everyone create invites"
        hint="Grants Create invites to Everyone. For specific groups, use Roles. Administrators can always invite."
        {...inviteAccess}
        disabled={!can('invites.create')}
      />
      {!can('invites.create') && (
        <p className="text-xs text-muted-foreground">
          You can change this only if your roles let you create invites
          yourself.
        </p>
      )}
      <div className="space-y-4 rounded-xl border bg-muted/30 p-4">
        <div className="space-y-1">
          <p className="text-sm font-medium">Limits for members</p>
          <p className="max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground">
            These limits apply to new invites from members without permission to
            create accounts.
          </p>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          {(
            [
              ['activeInvites', 'Active invites per person', 1, 100],
              ['usesPerInvite', 'Uses per invite', 1, 100],
              ['lifetimeDays', 'Longest expiry (days)', 1, 365],
            ] as const
          ).map(([field, label, min, max]) => {
            const path = `general.registrations.inviteLimits.${field}` as const
            return (
              <div key={field} className="space-y-2">
                <Label htmlFor={`invite-limit-${field}`}>{label}</Label>
                <div className="flex shrink-0 items-center gap-2">
                  <Input
                    id={`invite-limit-${field}`}
                    type="number"
                    inputMode="numeric"
                    min={min}
                    max={max}
                    value={values.general.registrations.inviteLimits[field]}
                    onChange={(event) => {
                      const value = Number.parseInt(event.target.value, 10)
                      if (Number.isNaN(value)) return
                      change(path, Math.min(max, Math.max(min, value)))
                    }}
                    className={cn(
                      numberFieldClassName,
                      isChanged(path) && changedFieldClassName
                    )}
                  />
                  {isChanged(path) && <ChangeIndicator />}
                </div>
              </div>
            )
          })}
        </div>
      </div>
      {(can('users.read') || can('roles.manage')) && (
        <div className="flex flex-wrap gap-2">
          {can('users.read') &&
            (can('invites.create') || can('invites.manage')) && (
              <Button variant="outline" size="sm" asChild>
                <Link href="/dashboard/users?tab=invites">Review invites</Link>
              </Button>
            )}
          {can('roles.manage') && (
            <Button variant="outline" size="sm" asChild>
              <Link href="/dashboard/roles">Manage roles</Link>
            </Button>
          )}
        </div>
      )}
    </SettingsCard>
  )
}

function SingleSignOnCard() {
  const { values } = useSettingsForm()
  return (
    <SettingsCard id="single-sign-on" title="Single sign-on (OIDC)">
      <SettingSwitch path="general.oidc.enabled" label="Enable OIDC sign-in" />
      {values.general.oidc.enabled && (
        <div className="space-y-4 rounded-xl border bg-muted/30 p-4">
          <SettingInput
            path="general.oidc.issuer"
            label="Issuer URL"
            placeholder="https://idp.example.com"
            hint={
              <>
                Flare discovers the provider&apos;s endpoints from{' '}
                <code>{'{issuer}'}/.well-known/openid-configuration</code>.
              </>
            }
          />
          <SettingInput path="general.oidc.clientId" label="Client ID" />
          <SettingInput
            path="general.oidc.clientSecret"
            label="Client secret"
            type="password"
          />
          <SettingInput
            path="general.oidc.buttonText"
            label="Sign-in button text"
            placeholder="Sign in with SSO"
          />
          <SettingSwitch
            path="general.oidc.autoProvision"
            label="Auto-provision users"
            hint="Create an account on the first SSO sign-in."
          />
          <p className="max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground">
            Matching email addresses won’t link accounts. Existing users must
            sign in locally or use their linked SSO account.
          </p>
          <SettingSwitch
            path="general.oidc.requireEmailVerified"
            label="Require verified email"
            hint="The provider must confirm the address first. Turn off only if you trust every account your provider can create."
          />
          <SettingSwitch
            path="general.oidc.enforceSso"
            label="OIDC auto-login"
            hint={
              <>
                Go straight to the provider. For password sign-in, visit{' '}
                <code className="break-all">{LOCAL_SIGN_IN_PATH}</code>.
              </>
            }
          />
        </div>
      )}
    </SettingsCard>
  )
}

function McpServerCard({
  buildInfo,
  mcpUrl,
}: {
  buildInfo: BuildInfo
  mcpUrl: string
}) {
  const { can, change, isChanged, saved, values } = useSettingsForm()
  const { mcp } = values.general
  // Turning administration through MCP off takes its permissions from every
  // agent for good, so that waits for a confirmation.
  const [confirmingAdministrationOff, setConfirmingAdministrationOff] =
    useState(false)

  return (
    <SettingsCard
      id="mcp-server"
      title="MCP server"
      description="Connect AI agents like Claude Code, Cursor and Codex to Flare."
    >
      <SettingSwitch
        path="general.mcp.enabled"
        label="Enable the MCP server"
        hint="Users sign in or provide a token. Agents can only do what both the connection and the user’s role allow."
      />
      {mcp.enabled && (
        <>
          <SwitchRow
            label="Allow administration through MCP"
            hint={`Agents can manage users, roles, other users’ content and settings only with permission from both the connection and the account’s role.${can('administrator') ? '' : ' Only an administrator can change this.'}`}
            changed={isChanged('general.mcp.administration')}
            checked={mcp.administration}
            disabled={!can('administrator')}
            onCheckedChange={(checked) => {
              // Only a saved grant has anything to take away.
              if (!checked && saved.general.mcp.administration)
                setConfirmingAdministrationOff(true)
              else change('general.mcp.administration', checked)
            }}
          />
          <ConfirmDialog
            open={confirmingAdministrationOff}
            onOpenChange={setConfirmingAdministrationOff}
            title="Turn off administration through MCP?"
            description="Saving removes admin permissions from all agent connections and tokens. Turning this back on won’t restore them."
            confirmLabel="Turn off"
            destructive
            onConfirm={() => change('general.mcp.administration', false)}
          />
        </>
      )}
      {mcp.enabled && (
        <div className="space-y-2">
          <Label htmlFor="mcp-server-url">Server URL</Label>
          <div className="flex max-w-xl flex-col gap-2 sm:flex-row">
            <Input
              id="mcp-server-url"
              readOnly
              value={mcpUrl}
              onFocus={(event) => event.currentTarget.select()}
              className="font-mono text-xs"
            />
            <CopyButton
              value={mcpUrl}
              name="server URL"
              label="Copy URL"
              className="shrink-0"
            />
          </div>
          {!reachableFromCloud(mcpUrl) && (
            <p className="max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground">
              Claude and ChatGPT on the web need a public HTTPS address. Local
              clients such as Claude Code, Cursor and VS Code can use this one.
              Links that Flare gives agents use it too.
            </p>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 [@media(pointer:coarse)]:[&>a]:py-1.5">
        {/* Connections live in Integrations, which needs its own permission. */}
        {saved.general.mcp.enabled && can('tokens.manage') && (
          <Link
            href={newIntentHref(
              '/dashboard/profile?section=integrations#connections',
              'agent'
            )}
            className={cn('text-sm', textLinkClassName)}
          >
            Connect an agent
          </Link>
        )}
        <HandbookLink
          href={getDocumentationUrl(buildInfo, 'guide/agents.html')}
        >
          Read the agents guide
        </HandbookLink>
      </div>
    </SettingsCard>
  )
}

function FileStorageCard({ buildInfo }: { buildInfo: BuildInfo }) {
  const { values, isChanged } = useSettingsForm()
  const { provider } = values.general.storage
  const providerChanged = isChanged('general.storage.provider')
  return (
    <SettingsCard id="file-storage" title="File storage">
      <div className="space-y-2">
        <Label>Storage provider</Label>
        <SettingSelect
          path="general.storage.provider"
          aria-label="Storage provider"
          aria-describedby={
            providerChanged ? 'storage-provider-change' : undefined
          }
          options={[
            { value: 'local', label: 'Local storage' },
            { value: 's3', label: 'S3 storage' },
          ]}
        />
        {providerChanged && (
          <p
            id="storage-provider-change"
            className="max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground"
          >
            Files already uploaded are not moved. Copy them to the new storage
            first, or they stop opening.{' '}
            <HandbookLink
              href={getDocumentationUrl(
                buildInfo,
                'hosting/storage.html#changing-backend-or-bucket'
              )}
            >
              How to move files
            </HandbookLink>
          </p>
        )}
      </div>
      {provider === 's3' && <S3Settings />}
      <MaxUploadSize />
      <ExportLifetime />
    </SettingsCard>
  )
}

function S3Settings() {
  return (
    <div className="space-y-4 rounded-xl border bg-muted/30 p-4">
      <SettingInput
        path="general.storage.s3.bucket"
        label="S3 bucket"
        placeholder="my-bucket"
      />
      <SettingInput
        path="general.storage.s3.region"
        label="Region"
        placeholder="us-east-1"
      />
      <SettingInput
        path="general.storage.s3.accessKeyId"
        label="Access key ID"
        type="password"
        placeholder="AKIAXXXXXXXXXXXXXXXX"
      />
      <SettingInput
        path="general.storage.s3.secretAccessKey"
        label="Secret access key"
        type="password"
      />
      <SettingInput
        path="general.storage.s3.endpoint"
        label={
          <>
            Custom endpoint{' '}
            <span className="font-normal text-muted-foreground">
              (optional)
            </span>
          </>
        }
        placeholder="https://s3.custom-domain.com"
        hint="For S3-compatible services like MinIO or DigitalOcean Spaces."
      />
      <SettingSwitch
        path="general.storage.s3.forcePathStyle"
        label="Force path style"
        hint="For services that expect endpoint/bucket/key URLs instead of a bucket subdomain."
      />
    </div>
  )
}

function MaxUploadSize() {
  const { values, isChanged, change } = useSettingsForm()
  const unlimited = Boolean(values.general.storage.maxUploadSize.unlimited)
  const unlimitedPath = 'general.storage.maxUploadSize.unlimited'
  const unlimitedChanged = isChanged(unlimitedPath)
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label>Maximum upload size</Label>
        <div className="flex items-center gap-2">
          <Label
            htmlFor="max-upload-size-unlimited"
            className="text-xs font-normal text-muted-foreground"
          >
            No limit
          </Label>
          <Switch
            id="max-upload-size-unlimited"
            checked={unlimited}
            onCheckedChange={(checked) => change(unlimitedPath, checked)}
            className={cn(unlimitedChanged && changedFieldClassName)}
          />
          {unlimitedChanged && <ChangeIndicator />}
        </div>
      </div>
      {!unlimited && (
        <SettingSize
          path="general.storage.maxUploadSize"
          label="Maximum upload size"
          units={['MB', 'GB', 'TB']}
          min={1}
          placeholder="100"
        />
      )}
    </div>
  )
}

/** A lifetime saved through the API need not be one of the choices. */
function customLifetimeLabel(hours: number) {
  return hours % 24 === 0
    ? `${hours / 24} days`
    : `${hours} ${hours === 1 ? 'hour' : 'hours'}`
}

function ExportLifetime() {
  const { values } = useSettingsForm()
  const hours = values.general.storage.exportLifetimeHours
  const choices = EXPORT_LIFETIME_CHOICES.some((item) => item.hours === hours)
    ? EXPORT_LIFETIME_CHOICES
    : [
        ...EXPORT_LIFETIME_CHOICES,
        { hours, label: customLifetimeLabel(hours) },
      ].sort((a, b) => a.hours - b.hours)
  return (
    <div className="space-y-2">
      <Label htmlFor="export-lifetime">Keep finished data exports for</Label>
      <SettingSelect
        id="export-lifetime"
        className="w-40"
        path="general.storage.exportLifetimeHours"
        options={choices.map(({ hours, label }) => ({ value: hours, label }))}
      />
      <p className="max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground">
        Exports use storage until deleted and don’t count toward quotas.
      </p>
    </div>
  )
}

function StorageQuotasCard() {
  const { values, can } = useSettingsForm()
  const quotasOn = values.general.storage.quotas.enabled
  return (
    <SettingsCard id="storage-quotas" title="Storage quotas">
      <SettingSwitch
        path="general.storage.quotas.enabled"
        label="User quotas"
      />
      <div className="space-y-2">
        <Label className={cn(!quotasOn && 'text-muted-foreground')}>
          Data quota per user
        </Label>
        <SettingSize
          path="general.storage.quotas.default"
          label="Data quota per user"
          units={['MB', 'GB']}
          disabled={!quotasOn}
          placeholder="500"
        />
        <p className="max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground">
          Applies to everyone except users with “Bypass storage quota”.
          {can('roles.manage') && (
            <>
              {' '}
              <Link
                href="/dashboard/roles"
                className={cn(
                  textLinkClassName,
                  '[@media(pointer:coarse)]:inline-block [@media(pointer:coarse)]:leading-6'
                )}
              >
                Manage roles
              </Link>
            </>
          )}
        </p>
      </div>
    </SettingsCard>
  )
}

function FaviconCard({
  favicon: { draft, setDraft, previewUrl },
  saved,
  isSaving,
}: {
  favicon: FaviconDraft
  saved: string | null
  isSaving: boolean
}) {
  const savedUrl = faviconUrl(saved)
  const shownUrl = draft === 'removed' ? null : (previewUrl ?? savedUrl)
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div className="space-y-1.5">
          <CardTitle>Favicon</CardTitle>
        </div>
        {draft && <ChangeIndicator />}
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex min-h-11 items-center justify-between gap-3 rounded-lg border bg-muted/20 px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <img
              src={shownUrl ?? '/icon.svg'}
              alt=""
              className="h-6 w-6 shrink-0"
            />
            <span className="truncate text-sm text-muted-foreground">
              {previewUrl
                ? 'New favicon (unsaved)'
                : draft
                  ? 'Flare icon (unsaved)'
                  : savedUrl
                    ? 'Current favicon'
                    : 'Flare icon'}
            </span>
          </div>
          {shownUrl && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isSaving}
              aria-label="Remove favicon"
              onClick={() => setDraft(savedUrl ? 'removed' : null)}
            >
              <Trash2 className="h-4 w-4" />
              Remove
            </Button>
          )}
        </div>
        <div>
          <div className="flex items-center justify-center w-full">
            <label className="relative flex h-32 w-full cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-control bg-muted/20 transition-colors hover:border-primary hover:bg-primary/5 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-background">
              <div className="flex flex-col items-center justify-center pt-5 pb-6">
                <Upload className="h-8 w-8 mb-2 text-muted-foreground" />
                <p className="max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground">
                  Upload favicon
                </p>
                <p className="text-xs text-muted-foreground mt-1">
                  PNG up to 1 MB
                </p>
              </div>
              <input
                type="file"
                disabled={isSaving}
                className="sr-only"
                aria-label="Upload favicon"
                accept={FAVICON_TYPE}
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  // Lets the same file be chosen again after Remove.
                  e.target.value = ''
                  if (!file) return

                  const problem = faviconProblem(file)
                  if (problem) {
                    toastError(problem.title, problem.message)
                    return
                  }

                  setDraft({ file, url: URL.createObjectURL(file) })
                }}
              />
            </label>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}

function ClassicColors() {
  const { change, values } = useSettingsForm()
  return (
    <details className="rounded-xl border bg-card p-5" id="classic-colors">
      <summary className="cursor-pointer text-lg font-semibold tracking-tight">
        Classic color controls
      </summary>
      <p className="my-4 text-sm text-muted-foreground">
        {values.customization.published.theme.enabled
          ? 'The published studio theme sets the colors. To use these, turn off Use studio theme and publish.'
          : 'Classic colors use one palette. Use the studio theme for separate light and dark palettes.'}
      </p>
      <fieldset
        disabled={values.customization.published.theme.enabled}
        className="min-w-0 disabled:opacity-50"
      >
        <ThemeCustomizer
          onColorChange={(colors) =>
            change('appearance.customColors', {
              ...values.appearance.customColors,
              ...colors,
            })
          }
          initialColors={values.appearance.customColors}
        />
      </fieldset>
      <p className="mt-4 text-sm leading-relaxed text-muted-foreground">
        Choose Save settings to apply classic colors. Publish studio changes
        separately.
      </p>
    </details>
  )
}

function CustomStyles() {
  const { can } = useSettingsForm()
  if (!can(CUSTOM_STYLES_PERMISSION)) return null
  return (
    <details
      id="advanced-styles"
      className="scroll-mt-28 rounded-xl border bg-card p-5"
    >
      <summary className="cursor-pointer text-lg font-semibold tracking-tight">
        Custom CSS and HTML
      </summary>
      <p className="mt-2 text-sm text-muted-foreground">
        Save settings to apply your code. Recovery mode skips custom code.
      </p>
      <div className="mt-5 space-y-6">
        <CodeCard
          path="advanced.customCSS"
          title="Custom CSS"
          icon={Code}
          language="css"
        />
        <CodeCard
          path="advanced.customHead"
          title="Head HTML"
          description="Inserted in the page head before custom CSS."
          icon={FileCode}
          language="html"
        />
      </div>
    </details>
  )
}

/**
 * The code editor, loaded when one is opened. A tab from before an upgrade
 * can't get its script any more and edits in a plain field, because a reload
 * would lose what isn't saved.
 */
const CodeField = lazy(() =>
  import('@/components/settings/code-field').catch(() => ({
    default: PlainCodeField,
  }))
)

function PlainCodeField({ label, value, onChange, className }: CodeFieldProps) {
  return (
    <Textarea
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      spellCheck={false}
      className={cn(className, 'h-[202px] overflow-auto font-mono')}
    />
  )
}

function CodeCard({
  path,
  title,
  description,
  icon: Icon,
  language,
}: {
  path: 'advanced.customCSS' | 'advanced.customHead'
  title: string
  description?: string
  icon: LucideIcon
  language: CodeFieldProps['language']
}) {
  const { resolvedTheme } = useTheme()
  const [open, setOpen] = useState(false)
  const { values, isChanged, change } = useSettingsForm()
  const changed = isChanged(path)
  return (
    <Card>
      <CardHeader className="items-start gap-3 space-y-0 sm:flex-row sm:justify-between">
        <div className="min-w-0 space-y-1.5">
          <CardTitle className="flex items-center gap-2">
            {title}
            {changed && <ChangeIndicator />}
          </CardTitle>
          {description && (
            <CardDescription className="text-pretty">
              {description}
            </CardDescription>
          )}
        </div>
        <Button
          variant="outline"
          size="sm"
          aria-expanded={open}
          aria-label={`${open ? 'Close' : 'Open'} editor for ${title}`}
          onClick={() => setOpen(!open)}
        >
          <Icon />
          {open ? 'Close editor' : 'Open editor'}
        </Button>
      </CardHeader>
      {open && (
        <CardContent>
          <Suspense fallback={<div className="h-[202px]" />}>
            <CodeField
              label={title}
              value={String(readPath(values, path))}
              language={language}
              onChange={(value) => change(path, value)}
              theme={resolvedTheme === 'light' ? 'light' : 'dark'}
              className={cn(
                'overflow-hidden rounded-md border text-sm',
                changed && 'border-primary'
              )}
            />
          </Suspense>
        </CardContent>
      )}
    </Card>
  )
}

function RecoveryNotice() {
  return (
    <Alert variant="info" role="status">
      <InfoIcon />
      <AlertDescription>
        Appearance recovery is active. Custom CSS and head HTML are disabled on
        this page.{' '}
        {/* A full page load: the recovery styles come with the HTML. */}
        <a
          href="/dashboard/settings?section=appearance"
          className="underline underline-offset-4"
        >
          Return to your live appearance
        </a>
        .
      </AlertDescription>
    </Alert>
  )
}

/** A panel of settings cards, read only when the roles don't allow changes. */
function EditablePanel({
  active,
  editable,
  children,
}: {
  active: boolean
  editable: boolean
  children: React.ReactNode
}) {
  return (
    <PreferencesPanel active={active}>
      {!editable && (
        <p className="mb-4 text-sm text-muted-foreground">
          Read only. Your roles do not allow changing these settings.
        </p>
      )}
      {/* min-w-0: a fieldset is otherwise never narrower than its widest
          line, which would push the page past a phone's screen. */}
      <fieldset disabled={!editable} className="min-w-0">
        <div className="space-y-6">{children}</div>
      </fieldset>
    </PreferencesPanel>
  )
}

function NoAccessNote({ area }: { area: 'appearance' | 'email' }) {
  return (
    <p className="rounded-xl border bg-card p-5 text-sm text-muted-foreground">
      Your roles don’t include {area} settings. Ask an administrator for access.
    </p>
  )
}
