'use client'

import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
} from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'

import type { BuildInfo } from '@/types/dto/updates'
import { css } from '@codemirror/lang-css'
import { html } from '@codemirror/lang-html'
import CodeMirror from '@uiw/react-codemirror'
import DOMPurify from 'dompurify'
import { deepEqual } from 'fast-equals'
import {
  ArrowUpRight,
  BookOpen,
  Circle,
  Code,
  FileCode,
  Github,
  HardDrive,
  Heart,
  InfoIcon,
  Lock,
  Mail,
  Palette,
  Save,
  Settings2,
  ShieldCheck,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react'
import { createPortal } from 'react-dom'

import { CustomizationStudio } from '@/components/customization/customization-studio'
import { RecoveryLink } from '@/components/customization/recovery-link'
import { EmailSettings } from '@/components/email/email-settings'
import { CopyButton } from '@/components/integrations/copy-button'
import {
  PreferencesPanel,
  PreferencesShell,
} from '@/components/preferences/preferences-shell'
import { InstanceVersion } from '@/components/settings/instance-version'
import { SearchIndexing } from '@/components/settings/search-indexing'
import { SettingsFileCard } from '@/components/settings/settings-file'
import {
  destructiveActionClassName,
  numberFieldClassName,
} from '@/components/shared/form-styles'
import { Icons } from '@/components/shared/icons'
import { SaveBar } from '@/components/shared/save-bar'
import { ThemeCustomizer } from '@/components/theme/theme-customizer'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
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
import { apiRequest } from '@/lib/client/request'
import type { FlareConfig } from '@/lib/config'
import {
  PORTABLE_LABELS,
  type PortablePath,
  isPinnedPath,
  withPortableValues,
} from '@/lib/config/portable'
import type { SettingsImportChange } from '@/lib/config/settings-file'
import {
  FAVICON_TYPE,
  faviconProblem,
  faviconUrl,
} from '@/lib/customization/favicon'
import { CLASSIC_PALETTE } from '@/lib/customization/legacy-appearance'
import type { CustomizationState } from '@/lib/customization/schema'
import { getDocumentationUrl } from '@/lib/documentation'
import { FEATURES, FEATURE_NAMES, type Feature } from '@/lib/features'
import {
  INSTANCE_PAGES,
  INSTANCE_PAGE_MAX,
  INSTANCE_PAGE_TITLES,
  type InstancePage,
} from '@/lib/instance-pages'
import { reachableFromCloud } from '@/lib/mcp/clients'
import { CUSTOM_STYLES_PERMISSION } from '@/lib/permissions/settings'
import {
  SETTINGS_SECTIONS,
  SETTINGS_SECTION_ALIASES,
} from '@/lib/preferences/navigation'
import { cn } from '@/lib/utils'

import { useHydrated } from '@/hooks/use-hydrated'
import { usePermissions } from '@/hooks/use-permissions'
import { usePreferenceSection } from '@/hooks/use-preference-section'
import { useToast } from '@/hooks/use-toast'

interface ColorConfig {
  background: string
  foreground: string
  card: string
  cardForeground: string
  popover: string
  popoverForeground: string
  primary: string
  primaryForeground: string
  secondary: string
  secondaryForeground: string
  muted: string
  mutedForeground: string
  accent: string
  accentForeground: string
  destructive: string
  destructiveForeground: string
  border: string
  input: string
  ring: string
}

type SettingValue<T extends keyof FlareConfig['settings']> = Partial<
  FlareConfig['settings'][T]
>

const isSafeUrl = (url: string | null): url is string => {
  if (!url) return false
  return url.startsWith('blob:') && /^blob:https?:\/\//.test(url)
}

/** The handbook page on connecting agents, in this build's version of the docs. */
function agentsGuideUrl(build: BuildInfo) {
  const handbook = getDocumentationUrl(build)
  // A build without a handbook of its own gets the version list instead.
  return handbook.endsWith('/') ? `${handbook}guide/agents.html` : handbook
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

/** Whether the value at `fieldPath` in a settings section has been edited. */
function fieldChanged(
  savedConfig: FlareConfig,
  workingConfig: FlareConfig,
  section: keyof FlareConfig['settings'],
  fieldPath: string[]
) {
  let savedValue: unknown = savedConfig.settings[section]
  let workingValue: unknown = workingConfig.settings[section]

  for (const field of fieldPath) {
    if (
      typeof savedValue !== 'object' ||
      savedValue === null ||
      typeof workingValue !== 'object' ||
      workingValue === null
    ) {
      return false
    }

    savedValue = (savedValue as Record<string, unknown>)[field]
    workingValue = (workingValue as Record<string, unknown>)[field]
  }

  return !deepEqual(savedValue, workingValue)
}

const noSubscription = () => () => {}

/** What every settings card reads and changes. */
type SettingsForm = {
  can: ReturnType<typeof usePermissions>['can']
  workingConfig: FlareConfig
  savedConfig: FlareConfig
  handleSettingChange: <T extends keyof FlareConfig['settings']>(
    section: T,
    value: SettingValue<T>
  ) => void
  isFieldChanged: (
    section: keyof FlareConfig['settings'],
    fieldPath: string[]
  ) => boolean
  getFieldClasses: (
    section: keyof FlareConfig['settings'],
    fieldPath: string[]
  ) => string
  /** Whether the config file holds this setting, so it can't change here. */
  pinned: (path: PortablePath) => boolean
}

/**
 * A setting's controls, read only while the config file holds it. Around a
 * block of its own, `block` keeps the block's place in the card's spacing.
 */
function Pinned({
  form,
  path,
  block = false,
  children,
}: {
  form: SettingsForm
  path: PortablePath
  block?: boolean
  children: React.ReactNode
}) {
  if (!form.pinned(path)) return children
  return (
    <fieldset disabled className={block ? 'min-w-0' : 'contents'}>
      {children}
    </fieldset>
  )
}

/** Names the settings in a card that the config file holds. */
function PinnedNote({
  form,
  paths,
}: {
  form: SettingsForm
  paths: readonly PortablePath[]
}) {
  const held = paths.filter(form.pinned)
  if (!held.length) return null
  const names = held.map((path) => PORTABLE_LABELS[path])
  const list =
    names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  return (
    <p className="flex items-start gap-2 text-sm text-muted-foreground">
      <Lock className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>
        {held.length === paths.length
          ? 'Set by config file.'
          : `${list} ${held.length === 1 ? 'is' : 'are'} set by config file.`}
      </span>
    </p>
  )
}

function ChangeIndicator() {
  return (
    <div className="flex items-center">
      <Circle className="h-2 w-2 fill-primary text-primary animate-pulse" />
    </div>
  )
}

/** The settings sections, each marked when it has unsaved changes. */
function settingsSections(
  savedConfig: FlareConfig,
  workingConfig: FlareConfig,
  changes: {
    inviteAccessChanged: boolean
    studioDirty: boolean
    faviconChanged: boolean
  }
) {
  return [
    {
      id: 'general',
      title: 'General',
      description: 'Features, front door, pages, search',
      icon: Settings2,
      dirty:
        !deepEqual(
          savedConfig.settings.general.features,
          workingConfig.settings.general.features
        ) ||
        savedConfig.settings.general.frontDoor !==
          workingConfig.settings.general.frontDoor ||
        !deepEqual(
          savedConfig.settings.general.pages,
          workingConfig.settings.general.pages
        ) ||
        !deepEqual(
          savedConfig.settings.general.ocr,
          workingConfig.settings.general.ocr
        ) ||
        !deepEqual(
          savedConfig.settings.general.visualSearch,
          workingConfig.settings.general.visualSearch
        ) ||
        !deepEqual(
          savedConfig.settings.general.credits,
          workingConfig.settings.general.credits
        ),
    },
    {
      id: 'access',
      title: 'Access',
      description: 'Registration, invites, SSO, MCP',
      icon: ShieldCheck,
      dirty:
        changes.inviteAccessChanged ||
        !deepEqual(
          savedConfig.settings.general.registrations,
          workingConfig.settings.general.registrations
        ) ||
        !deepEqual(
          savedConfig.settings.general.oidc,
          workingConfig.settings.general.oidc
        ) ||
        !deepEqual(
          savedConfig.settings.general.mcp,
          workingConfig.settings.general.mcp
        ),
    },
    {
      id: 'storage',
      title: 'Storage',
      description: 'Provider, upload size, quotas',
      icon: HardDrive,
      dirty: !deepEqual(
        savedConfig.settings.general.storage,
        workingConfig.settings.general.storage
      ),
    },
    {
      id: 'appearance',
      title: 'Appearance',
      description: 'Branding, theme, share page, CSS',
      icon: Palette,
      dirty:
        changes.studioDirty ||
        !deepEqual(
          savedConfig.settings.appearance,
          workingConfig.settings.appearance
        ) ||
        changes.faviconChanged ||
        !deepEqual(
          savedConfig.settings.advanced,
          workingConfig.settings.advanced
        ),
    },
    {
      id: 'email',
      title: 'Email',
      description: 'Password recovery, verification',
      icon: Mail,
    },
  ] as const
}

/**
 * The sections the save bar names. Appearance counts only for the changes
 * this page saves, not for the studio's own draft.
 */
function changedGroups(
  sections: ReturnType<typeof settingsSections>,
  savedConfig: FlareConfig,
  workingConfig: FlareConfig,
  faviconChanged: boolean
) {
  return sections
    .filter(
      (section) =>
        'dirty' in section &&
        section.dirty &&
        (section.id !== 'appearance' ||
          faviconChanged ||
          !deepEqual(
            savedConfig.settings.advanced,
            workingConfig.settings.advanced
          ) ||
          !deepEqual(
            savedConfig.settings.appearance,
            workingConfig.settings.appearance
          ))
    )
    .map((section) => section.title)
}

function withCustomization(customization: CustomizationState) {
  return (config: FlareConfig): FlareConfig => ({
    ...config,
    settings: { ...config.settings, customization },
  })
}

function resetClassicTheme(config: FlareConfig): FlareConfig {
  return {
    ...config,
    settings: {
      ...config.settings,
      appearance: {
        ...config.settings.appearance,
        theme: 'dark',
        customColors: { ...CLASSIC_PALETTE },
      },
    },
  }
}

function withFavicon(favicon: string | null) {
  return (config: FlareConfig): FlareConfig => ({
    ...config,
    settings: {
      ...config.settings,
      appearance: { ...config.settings.appearance, favicon },
    },
  })
}

/** Uploads the chosen favicon, or removes the saved one, and returns its address. */
async function saveFavicon(file: File | null): Promise<string | null> {
  if (!file) {
    await apiRequest('/api/settings/favicon', {
      method: 'DELETE',
      fallback: 'Failed to remove favicon',
    })
    return null
  }
  const formData = new FormData()
  formData.append('file', file)
  const { url } = await apiRequest<{ url: string }>('/api/settings/favicon', {
    body: formData,
    fallback: 'Failed to upload favicon',
    whole: true,
  })
  return url
}

export function InstanceSettings({
  initialConfig,
  initialSection,
  buildInfo,
  recovery = false,
  initialEveryoneCanInvite = false,
  publicAddress = null,
  uploadDefaultsFollowers = null,
  pinnedSettings = [],
}: {
  initialConfig: FlareConfig
  initialSection: (typeof SETTINGS_SECTIONS)[number]
  buildInfo: BuildInfo
  recovery?: boolean
  initialEveryoneCanInvite?: boolean
  /** NEXTAUTH_URL without a trailing slash, or null when it is not set. */
  publicAddress?: string | null
  /** How many accounts leave every upload default to the instance. */
  uploadDefaultsFollowers?: { following: number; total: number } | null
  /** Settings paths the config file holds. */
  pinnedSettings?: string[]
}) {
  const { can } = usePermissions()
  // Without a configured address, agents can only be told the one in use.
  const browserAddress = useSyncExternalStore(
    noSubscription,
    () => window.location.origin,
    () => ''
  )
  const mcpUrl = `${publicAddress ?? browserAddress}/api/mcp`
  const [activeSection, setSection] = usePreferenceSection(
    SETTINGS_SECTIONS,
    initialSection,
    SETTINGS_SECTION_ALIASES
  )
  const [studioDirty, setStudioDirty] = useState(false)
  // A save finishing after a reset would put the old classic colors back in
  // savedConfig, so the two never run at once.
  const [themeResetting, setThemeResetting] = useState(false)
  const { toast } = useToast()
  const router = useRouter()
  const [savedConfig, setSavedConfig] = useState<FlareConfig>(initialConfig)
  const [workingConfig, setWorkingConfig] = useState<FlareConfig>(() =>
    structuredClone(initialConfig)
  )
  const handleStudioStateChange = useCallback(
    (customization: CustomizationState) => {
      setSavedConfig(withCustomization(customization))
      setWorkingConfig(withCustomization(customization))
    },
    []
  )
  // The studio's theme reset also returns the classic colors to Flare's
  // defaults on the server; show that here without a reload.
  const handleThemeReset = useCallback(() => {
    setSavedConfig(resetClassicTheme)
    setWorkingConfig(resetClassicTheme)
  }, [])
  const favicon = useFaviconDraft(workingConfig.settings.appearance.favicon)
  const { pendingFaviconFile, faviconRemoval, hasFaviconChanged } = favicon
  const [isSaving, setIsSaving] = useState(false)
  // Stored on the Everyone role, not in the config document.
  const [savedEveryoneCanInvite, setSavedEveryoneCanInvite] = useState(
    initialEveryoneCanInvite
  )
  const [everyoneCanInvite, setEveryoneCanInvite] = useState(
    initialEveryoneCanInvite
  )
  const inviteAccessChanged = everyoneCanInvite !== savedEveryoneCanInvite
  // Turning administration through MCP off takes its permissions from every
  // agent for good, so that waits for a confirmation.
  const [confirmingAdministrationOff, setConfirmingAdministrationOff] =
    useState(false)

  const hasChanges =
    !deepEqual(savedConfig, workingConfig) ||
    pendingFaviconFile !== null ||
    faviconRemoval ||
    inviteAccessChanged

  const saveChanges = async () => {
    const snapshot = structuredClone(workingConfig)
    let saved = savedConfig
    try {
      setIsSaving(true)
      if (pendingFaviconFile || faviconRemoval) {
        // The upload or removal saved the favicon's address; record it, never
        // send it.
        const address = await saveFavicon(pendingFaviconFile)
        snapshot.settings.appearance.favicon = address
        saved = withFavicon(address)(saved)
        setSavedConfig(withFavicon(address))
        setWorkingConfig(withFavicon(address))
        favicon.clear()
      }
      const settings = changedFields(saved.settings, snapshot.settings)
      if (settings !== undefined) {
        await apiRequest('/api/settings', {
          method: 'PATCH',
          body: { settings },
          fallback: 'Please try again.',
        })
        // Appearance publication and email own their own saves. Preserve any
        // changes they completed while the general settings request was running.
        setSavedConfig((previous) => ({
          ...snapshot,
          settings: {
            ...snapshot.settings,
            customization: previous.settings.customization,
            email: previous.settings.email,
          },
        }))
      }
      if (inviteAccessChanged) {
        const requested = everyoneCanInvite
        await apiRequest('/api/settings/invites', {
          method: 'PUT',
          body: { everyoneCanInvite: requested },
          fallback: 'Who can create invites wasn’t saved. Please try again.',
        })
        setSavedEveryoneCanInvite(requested)
      }
      router.refresh()
      toast({
        title: 'Settings saved',
      })
    } catch (error) {
      toast({
        title: 'Couldn’t save settings',
        description:
          error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      })
    }
    setIsSaving(false)
  }

  const discardChanges = () => {
    if (!savedConfig) return

    favicon.discard()

    setWorkingConfig(structuredClone(savedConfig))
    setEveryoneCanInvite(savedEveryoneCanInvite)

    toast({ title: 'Changes discarded' })
  }

  const handleSettingChange = useCallback(
    <T extends keyof FlareConfig['settings']>(
      section: T,
      value: SettingValue<T>
    ) => {
      setWorkingConfig((previous) => ({
        ...previous,
        settings: {
          ...previous.settings,
          [section]: { ...previous.settings[section], ...value },
        },
      }))
    },
    []
  )

  // An import saved these; show them as saved, over any unsaved edits.
  const handleImported = useCallback((changes: SettingsImportChange[]) => {
    const values = new Map(changes.map((change) => [change.path, change.to]))
    setSavedConfig((previous) => withPortableValues(previous, values))
    setWorkingConfig((previous) => withPortableValues(previous, values))
  }, [])

  const isFieldChanged = (
    section: keyof FlareConfig['settings'],
    fieldPath: string[]
  ) => fieldChanged(savedConfig, workingConfig, section, fieldPath)

  const getFieldClasses = (
    section: keyof FlareConfig['settings'],
    fieldPath: string[]
  ) => {
    const isChanged = isFieldChanged(section, fieldPath)
    return isChanged ? 'border-primary ring-1 ring-primary bg-primary/5' : ''
  }
  const form: SettingsForm = {
    can,
    workingConfig,
    savedConfig,
    handleSettingChange,
    isFieldChanged,
    getFieldClasses,
    pinned: (path) => isPinnedPath(pinnedSettings, path),
  }

  const sections = settingsSections(savedConfig, workingConfig, {
    inviteAccessChanged,
    studioDirty,
    faviconChanged: hasFaviconChanged(),
  })
  const changedSettingsGroups = changedGroups(
    sections,
    savedConfig,
    workingConfig,
    hasFaviconChanged()
  )
  return (
    <PreferencesShell
      title="Settings"
      sections={sections}
      activeSection={activeSection}
      onSectionChange={setSection}
      actions={<DocumentationLink buildInfo={buildInfo} />}
      asideNote="These settings apply to everyone on your instance. Personal preferences live in Profile."
    >
      {recovery && activeSection !== 'appearance' && <RecoveryNotice />}
      <EditablePanel
        active={activeSection === 'general'}
        editable={can('settings.general')}
      >
        <FeaturesCard form={form} />
        <FrontDoorCard form={form} />
        <InstancePagesCard form={form} />
        <SearchCard form={form} />
        <CreditsCard form={form} />
        {can('administrator') && (
          <SettingsFileCard onImported={handleImported} />
        )}
        <InstanceInfoCard buildInfo={buildInfo} />
      </EditablePanel>
      <EditablePanel
        active={activeSection === 'access'}
        editable={can('settings.security')}
      >
        <RegistrationCard form={form} />
        <InvitesCard
          form={form}
          everyoneCanInvite={everyoneCanInvite}
          setEveryoneCanInvite={setEveryoneCanInvite}
          inviteAccessChanged={inviteAccessChanged}
        />
        <SingleSignOnCard form={form} />
        <McpServerCard
          form={form}
          buildInfo={buildInfo}
          confirmingAdministrationOff={confirmingAdministrationOff}
          setConfirmingAdministrationOff={setConfirmingAdministrationOff}
          mcpUrl={mcpUrl}
        />
      </EditablePanel>
      <EditablePanel
        active={activeSection === 'storage'}
        editable={can('settings.storage')}
      >
        <FileStorageCard form={form} />
        <StorageQuotasCard form={form} />
        <UploadDefaultsCard form={form} followers={uploadDefaultsFollowers} />
      </EditablePanel>
      <PreferencesPanel active={activeSection === 'appearance'}>
        {can('appearance.manage') ? (
          <AppearancePanel
            form={form}
            initialCustomization={initialConfig.settings.customization}
            recovery={recovery}
            onStateChange={handleStudioStateChange}
            onDirtyChange={setStudioDirty}
            onThemeReset={handleThemeReset}
            onThemeResetPending={setThemeResetting}
            isSaving={isSaving}
            favicon={favicon}
            toast={toast}
          />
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

      {hasChanges && (
        <UnsavedSettingsBar
          description={`${changedSettingsGroups.join(', ')}${hasFaviconChanged() ? ' · Favicon' : ''}`}
          busy={isSaving || themeResetting}
          isSaving={isSaving}
          onDiscard={discardChanges}
          onSave={saveChanges}
        />
      )}
    </PreferencesShell>
  )
}

type FaviconDraft = ReturnType<typeof useFaviconDraft>

function useFaviconDraft(
  saved: FlareConfig['settings']['appearance']['favicon']
) {
  const [pendingFaviconFile, setPendingFaviconFile] = useState<File | null>(
    null
  )
  const [faviconPreviewUrl, setFaviconPreviewUrl] = useState<string | null>(
    null
  )
  // Remove marks the saved favicon for removal; saving deletes it.
  const [faviconRemoval, setFaviconRemoval] = useState(false)

  useEffect(
    () => () => {
      if (faviconPreviewUrl) URL.revokeObjectURL(faviconPreviewUrl)
    },
    [faviconPreviewUrl]
  )

  const hasFaviconChanged = useCallback(() => {
    return pendingFaviconFile !== null || faviconRemoval
  }, [pendingFaviconFile, faviconRemoval])
  const savedFavicon = faviconUrl(saved)
  const shownFavicon = isSafeUrl(faviconPreviewUrl)
    ? DOMPurify.sanitize(faviconPreviewUrl)
    : faviconRemoval
      ? null
      : savedFavicon

  return {
    pendingFaviconFile,
    setPendingFaviconFile,
    faviconPreviewUrl,
    setFaviconPreviewUrl,
    faviconRemoval,
    setFaviconRemoval,
    hasFaviconChanged,
    savedFavicon,
    shownFavicon,
    clear() {
      setPendingFaviconFile(null)
      setFaviconPreviewUrl(null)
      setFaviconRemoval(false)
    },
    discard() {
      if (faviconPreviewUrl) {
        URL.revokeObjectURL(faviconPreviewUrl)
        setFaviconPreviewUrl(null)
      }
      setPendingFaviconFile(null)
      setFaviconRemoval(false)
    },
  }
}

function DocumentationLink({ buildInfo }: { buildInfo: BuildInfo }) {
  return (
    <Button variant="outline" asChild>
      <a
        href={getDocumentationUrl(buildInfo)}
        target="_blank"
        rel="noopener noreferrer"
      >
        <BookOpen aria-hidden="true" />
        Documentation
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    </Button>
  )
}

function AppearancePanel({
  form,
  initialCustomization,
  recovery,
  onStateChange,
  onDirtyChange,
  onThemeReset,
  onThemeResetPending,
  isSaving,
  favicon,
  toast,
}: {
  form: SettingsForm
  initialCustomization: FlareConfig['settings']['customization']
  recovery: boolean
  onStateChange: (customization: CustomizationState) => void
  onDirtyChange: (dirty: boolean) => void
  onThemeReset: () => void
  onThemeResetPending: (pending: boolean) => void
  isSaving: boolean
  favicon: FaviconDraft
  toast: ReturnType<typeof useToast>['toast']
}) {
  const [cssEditorOpen, setCssEditorOpen] = useState(false)
  const [htmlEditorOpen, setHtmlEditorOpen] = useState(false)
  return (
    <div>
      <div className="space-y-6">
        <CustomizationStudio
          initialState={initialCustomization}
          creditsFooter={form.savedConfig.settings.general.credits.showFooter}
          recovery={recovery}
          onStateChange={onStateChange}
          onDirtyChange={onDirtyChange}
          onThemeReset={onThemeReset}
          onThemeResetPending={onThemeResetPending}
          themeResetBlocked={isSaving}
        />
        <FaviconCard
          faviconPreviewUrl={favicon.faviconPreviewUrl}
          faviconRemoval={favicon.faviconRemoval}
          hasFaviconChanged={favicon.hasFaviconChanged}
          isSaving={isSaving}
          savedFavicon={favicon.savedFavicon}
          setFaviconPreviewUrl={favicon.setFaviconPreviewUrl}
          setFaviconRemoval={favicon.setFaviconRemoval}
          setPendingFaviconFile={favicon.setPendingFaviconFile}
          shownFavicon={favicon.shownFavicon}
          toast={toast}
        />
        <ClassicColors form={form} />
        <CustomStyles
          form={form}
          cssEditorOpen={cssEditorOpen}
          setCssEditorOpen={setCssEditorOpen}
          htmlEditorOpen={htmlEditorOpen}
          setHtmlEditorOpen={setHtmlEditorOpen}
        />
      </div>
    </div>
  )
}

function SearchCard({ form }: { form: SettingsForm }) {
  const {
    can,
    getFieldClasses,
    handleSettingChange,
    isFieldChanged,
    savedConfig,
    workingConfig,
  } = form
  return (
    <Card id="image-search" className="scroll-mt-28">
      <CardHeader>
        <CardTitle>Search</CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        <PinnedNote
          form={form}
          paths={['general.ocr.enabled', 'general.visualSearch.enabled']}
        />
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-0.5">
            <Label>Read text in images</Label>
            <p className="text-pretty text-sm text-muted-foreground">
              Lets search and tag rules find the words in uploaded images.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {isFieldChanged('general', ['ocr', 'enabled']) && (
              <ChangeIndicator />
            )}
            <Pinned form={form} path="general.ocr.enabled">
              <Switch
                aria-label="Read text in images"
                checked={workingConfig.settings.general.ocr.enabled}
                onCheckedChange={(checked) =>
                  handleSettingChange('general', {
                    ocr: { enabled: checked },
                  })
                }
                className={getFieldClasses('general', ['ocr', 'enabled'])}
              />
            </Pinned>
          </div>
        </div>
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-0.5">
            <Label htmlFor="visual-search">Visual search</Label>
            <p
              id="visual-search-description"
              className="text-pretty text-sm text-muted-foreground"
            >
              Find images and videos by describing them, like &ldquo;dog on a
              beach&rdquo;. Runs on this server; turning it on downloads a 156
              MB model once.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {isFieldChanged('general', ['visualSearch', 'enabled']) && (
              <ChangeIndicator />
            )}
            <Pinned form={form} path="general.visualSearch.enabled">
              <Switch
                id="visual-search"
                aria-describedby="visual-search-description"
                checked={workingConfig.settings.general.visualSearch.enabled}
                onCheckedChange={(checked) =>
                  handleSettingChange('general', {
                    visualSearch: { enabled: checked },
                  })
                }
                className={getFieldClasses('general', [
                  'visualSearch',
                  'enabled',
                ])}
              />
            </Pinned>
          </div>
        </div>
        <SearchIndexing
          canManage={can('settings.general')}
          saved={{
            visualSearch: savedConfig.settings.general.visualSearch.enabled,
            ocr: savedConfig.settings.general.ocr.enabled,
          }}
        />
      </CardContent>
    </Card>
  )
}

const FEATURE_HINTS: Record<Feature, string> = {
  pastes: 'Share text and code as files.',
  shortLinks: 'Short addresses that redirect to any page.',
  folderSharing: 'A public link to a folder’s public files.',
  webhooks: 'Tell another service when an upload is ready.',
}

function FeaturesCard({ form }: { form: SettingsForm }) {
  const {
    getFieldClasses,
    handleSettingChange,
    isFieldChanged,
    savedConfig,
    workingConfig,
  } = form
  const features = workingConfig.settings.general.features
  const cancelsDeliveries =
    savedConfig.settings.general.features.webhooks && !features.webhooks
  return (
    <Card id="features" className="scroll-mt-28">
      <CardHeader>
        <CardTitle>Features</CardTitle>
        <CardDescription>
          Turn off what this instance doesn’t use. Nobody can make new ones
          while it’s off, administrators included; what already exists keeps
          working and can still be removed.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <PinnedNote
          form={form}
          paths={FEATURES.map(
            (feature) => `general.features.${feature}` as const
          )}
        />
        {FEATURES.map((feature) => (
          <div
            key={feature}
            className="flex items-center justify-between gap-4"
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <Label htmlFor={`feature-${feature}`}>
                {FEATURE_NAMES[feature]}
              </Label>
              <p className="text-sm text-muted-foreground">
                {FEATURE_HINTS[feature]}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {isFieldChanged('general', ['features', feature]) && (
                <ChangeIndicator />
              )}
              <Pinned form={form} path={`general.features.${feature}`}>
                <Switch
                  id={`feature-${feature}`}
                  checked={features[feature]}
                  onCheckedChange={(checked) =>
                    handleSettingChange('general', {
                      features: { ...features, [feature]: checked },
                    })
                  }
                  className={getFieldClasses('general', ['features', feature])}
                />
              </Pinned>
            </div>
          </div>
        ))}
        {cancelsDeliveries && (
          <Alert variant="info" role="status">
            <InfoIcon aria-hidden="true" />
            <AlertDescription>
              Saving cancels every webhook delivery not yet sent. Turning
              webhooks back on sends new events only.
            </AlertDescription>
          </Alert>
        )}
      </CardContent>
    </Card>
  )
}

function FrontDoorCard({ form }: { form: SettingsForm }) {
  const {
    getFieldClasses,
    handleSettingChange,
    isFieldChanged,
    workingConfig,
  } = form
  return (
    <Card id="front-door" className="scroll-mt-28">
      <CardHeader>
        <CardTitle>Front door</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        <PinnedNote form={form} paths={['general.frontDoor']} />
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <Label htmlFor="front-door-choice">Signed-out visitors see</Label>
          <div className="flex items-center gap-2">
            {isFieldChanged('general', ['frontDoor']) && <ChangeIndicator />}
            <Pinned form={form} path="general.frontDoor">
              <Select
                value={workingConfig.settings.general.frontDoor}
                onValueChange={(frontDoor: 'signIn' | 'welcome') =>
                  handleSettingChange('general', { frontDoor })
                }
              >
                <SelectTrigger
                  id="front-door-choice"
                  className={cn(
                    'w-full sm:w-56',
                    getFieldClasses('general', ['frontDoor'])
                  )}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="signIn">Sign-in page</SelectItem>
                  <SelectItem value="welcome">Welcome page</SelectItem>
                </SelectContent>
              </Select>
            </Pinned>
          </div>
        </div>
        <p className="text-pretty text-sm text-muted-foreground">
          The welcome page shows the brand and tagline from Appearance, with
          Sign in and Create an account.{' '}
          <a
            href="/?preview=welcome"
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline underline-offset-4"
          >
            Preview it
          </a>
        </p>
      </CardContent>
    </Card>
  )
}

const PAGE_HINTS: Partial<Record<InstancePage, string>> = {
  contact: 'Shared files and folders link here as Report.',
}

function InstancePagesCard({ form }: { form: SettingsForm }) {
  const {
    getFieldClasses,
    handleSettingChange,
    isFieldChanged,
    workingConfig,
  } = form
  const pages = workingConfig.settings.general.pages
  return (
    <Card id="instance-pages" className="scroll-mt-28">
      <CardHeader>
        <CardTitle>Instance pages</CardTitle>
        <CardDescription>
          Plain text: a blank line starts a paragraph, and web and email
          addresses become links. A page with no text isn’t shown or linked.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <PinnedNote
          form={form}
          paths={INSTANCE_PAGES.map((page) => `general.pages.${page}` as const)}
        />
        {INSTANCE_PAGES.map((page) => (
          <div key={page} className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor={`instance-page-${page}`}>
                {INSTANCE_PAGE_TITLES[page]}
              </Label>
              {isFieldChanged('general', ['pages', page]) && (
                <ChangeIndicator />
              )}
            </div>
            <Pinned form={form} path={`general.pages.${page}`}>
              <Textarea
                id={`instance-page-${page}`}
                rows={page === 'contact' ? 3 : 5}
                maxLength={INSTANCE_PAGE_MAX}
                value={pages[page]}
                onChange={(event) =>
                  handleSettingChange('general', {
                    pages: { ...pages, [page]: event.target.value },
                  })
                }
                className={getFieldClasses('general', ['pages', page])}
              />
            </Pinned>
            {PAGE_HINTS[page] && (
              <p className="text-sm text-muted-foreground">
                {PAGE_HINTS[page]}
              </p>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  )
}

function CreditsCard({ form }: { form: SettingsForm }) {
  const {
    getFieldClasses,
    handleSettingChange,
    isFieldChanged,
    workingConfig,
  } = form
  return (
    <Card id="credits" className="scroll-mt-28">
      <CardHeader>
        <CardTitle>Credits</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-0.5">
            <Label>Show credits footer</Label>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {isFieldChanged('general', ['credits', 'showFooter']) && (
              <ChangeIndicator />
            )}
            <Switch
              aria-label="Show credits footer"
              checked={workingConfig.settings.general.credits.showFooter}
              onCheckedChange={(checked) =>
                handleSettingChange('general', {
                  credits: { showFooter: checked },
                })
              }
              className={getFieldClasses('general', ['credits', 'showFooter'])}
            />
          </div>
        </div>

        <Alert variant="info" role="status">
          <InfoIcon aria-hidden="true" />
          <AlertDescription>
            If you disable credits, please consider sponsoring the project to
            support its development.
          </AlertDescription>
        </Alert>
      </CardContent>
    </Card>
  )
}

function InstanceInfoCard({ buildInfo }: { buildInfo: BuildInfo }) {
  return (
    <Card id="instance-information" className="scroll-mt-28">
      <CardHeader>
        <CardTitle>Version</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <InstanceVersion buildInfo={buildInfo} />

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" asChild>
            <a
              href="https://github.com/FlintSH/flare"
              target="_blank"
              rel="noopener noreferrer"
            >
              <Github aria-hidden="true" />
              View on GitHub
            </a>
          </Button>
          <Button variant="outline" size="sm" asChild>
            <a
              href="https://ko-fi.com/FlintSH"
              target="_blank"
              rel="noopener noreferrer"
            >
              <Heart aria-hidden="true" />
              Sponsor
            </a>
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

function RegistrationCard({ form }: { form: SettingsForm }) {
  const {
    getFieldClasses,
    handleSettingChange,
    isFieldChanged,
    workingConfig,
  } = form
  return (
    <Card id="registration" className="scroll-mt-28">
      <CardHeader>
        <CardTitle>Registration</CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        <PinnedNote
          form={form}
          paths={[
            'general.registrations.enabled',
            'general.registrations.disabledMessage',
          ]}
        />
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-0.5">
            <Label>Allow registrations</Label>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {isFieldChanged('general', ['registrations', 'enabled']) && (
              <ChangeIndicator />
            )}
            <Pinned form={form} path="general.registrations.enabled">
              <Switch
                aria-label="Allow registrations"
                checked={workingConfig.settings.general.registrations.enabled}
                onCheckedChange={(checked) =>
                  handleSettingChange('general', {
                    registrations: {
                      ...workingConfig.settings.general.registrations,
                      enabled: checked,
                    },
                  })
                }
                className={getFieldClasses('general', [
                  'registrations',
                  'enabled',
                ])}
              />
            </Pinned>
          </div>
        </div>
        {!workingConfig.settings.general.registrations.enabled && (
          <div className="space-y-2">
            <Label>Registration disabled message</Label>
            <div className="flex shrink-0 items-center gap-2">
              <Pinned form={form} path="general.registrations.disabledMessage">
                <Input
                  aria-label="Registration disabled message"
                  placeholder="Registrations are currently disabled"
                  value={
                    workingConfig.settings.general.registrations
                      .disabledMessage || ''
                  }
                  onChange={(e) =>
                    handleSettingChange('general', {
                      registrations: {
                        ...workingConfig.settings.general.registrations,
                        disabledMessage: e.target.value,
                      },
                    })
                  }
                  className={getFieldClasses('general', [
                    'registrations',
                    'disabledMessage',
                  ])}
                />
              </Pinned>
              {isFieldChanged('general', [
                'registrations',
                'disabledMessage',
              ]) && <ChangeIndicator />}
            </div>
            <p className="text-pretty text-sm text-muted-foreground">
              Shown on the sign-in and welcome pages.
            </p>
          </div>
        )}
        {!workingConfig.settings.general.registrations.enabled && (
          <p className="text-pretty text-sm text-muted-foreground">
            People with an active invite link can still create an account.
          </p>
        )}
      </CardContent>
    </Card>
  )
}

function InvitesCard({
  form,
  everyoneCanInvite,
  setEveryoneCanInvite,
  inviteAccessChanged,
}: {
  form: SettingsForm
  everyoneCanInvite: boolean
  setEveryoneCanInvite: Dispatch<SetStateAction<boolean>>
  inviteAccessChanged: boolean
}) {
  const {
    can,
    getFieldClasses,
    handleSettingChange,
    isFieldChanged,
    workingConfig,
  } = form
  return (
    <Card id="invites" className="scroll-mt-28">
      <CardHeader>
        <CardTitle>Invites</CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-0.5">
            <Label htmlFor="everyone-can-invite">
              Let everyone create invites
            </Label>
            <p className="text-pretty text-sm text-muted-foreground">
              Grants Create invites to the Everyone role. Administrators can
              always invite. To allow only some people, use Roles.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {inviteAccessChanged && <ChangeIndicator />}
            <Switch
              id="everyone-can-invite"
              checked={everyoneCanInvite}
              onCheckedChange={setEveryoneCanInvite}
              disabled={!can('invites.create')}
              className={
                inviteAccessChanged
                  ? 'border-primary ring-1 ring-primary bg-primary/5'
                  : ''
              }
            />
          </div>
        </div>
        {!can('invites.create') && (
          <p className="text-xs text-muted-foreground">
            You can change this only if your roles let you create invites
            yourself.
          </p>
        )}
        <div className="space-y-4 rounded-xl border bg-muted/30 p-4">
          <div className="space-y-1">
            <p className="text-sm font-medium">Limits for members</p>
            <p className="text-pretty text-sm text-muted-foreground">
              Apply to people who can invite but cannot create accounts
              directly. Changes affect invites created afterward.
            </p>
          </div>
          <PinnedNote
            form={form}
            paths={[
              'general.registrations.inviteLimits.activeInvites',
              'general.registrations.inviteLimits.usesPerInvite',
              'general.registrations.inviteLimits.lifetimeDays',
            ]}
          />
          <div className="grid gap-4 sm:grid-cols-3">
            {(
              [
                ['activeInvites', 'Active invites per person', 1, 100],
                ['usesPerInvite', 'Uses per invite', 1, 100],
                ['lifetimeDays', 'Longest expiry (days)', 1, 365],
              ] as const
            ).map(([field, label, min, max]) => (
              <div key={field} className="space-y-2">
                <Label htmlFor={`invite-limit-${field}`}>{label}</Label>
                <div className="flex shrink-0 items-center gap-2">
                  <Pinned
                    form={form}
                    path={`general.registrations.inviteLimits.${field}`}
                  >
                    <Input
                      id={`invite-limit-${field}`}
                      type="number"
                      inputMode="numeric"
                      min={min}
                      max={max}
                      value={
                        workingConfig.settings.general.registrations
                          .inviteLimits[field]
                      }
                      onChange={(event) => {
                        const value = Number.parseInt(event.target.value, 10)
                        if (Number.isNaN(value)) return
                        handleSettingChange('general', {
                          registrations: {
                            ...workingConfig.settings.general.registrations,
                            inviteLimits: {
                              ...workingConfig.settings.general.registrations
                                .inviteLimits,
                              [field]: Math.min(max, Math.max(min, value)),
                            },
                          },
                        })
                      }}
                      className={cn(
                        numberFieldClassName,
                        getFieldClasses('general', [
                          'registrations',
                          'inviteLimits',
                          field,
                        ])
                      )}
                    />
                  </Pinned>
                  {isFieldChanged('general', [
                    'registrations',
                    'inviteLimits',
                    field,
                  ]) && <ChangeIndicator />}
                </div>
              </div>
            ))}
          </div>
        </div>
        {(can('users.read') || can('roles.manage')) && (
          <div className="flex flex-wrap gap-2">
            {can('users.read') &&
              (can('invites.create') || can('invites.manage')) && (
                <Button variant="outline" size="sm" asChild>
                  <Link href="/dashboard/users?tab=invites">
                    Review invites
                  </Link>
                </Button>
              )}
            {can('roles.manage') && (
              <Button variant="outline" size="sm" asChild>
                <Link href="/dashboard/roles">Manage roles</Link>
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

function SingleSignOnCard({ form }: { form: SettingsForm }) {
  const {
    getFieldClasses,
    handleSettingChange,
    isFieldChanged,
    workingConfig,
  } = form
  return (
    <Card id="single-sign-on" className="scroll-mt-28">
      <CardHeader>
        <CardTitle>Single sign-on (OIDC)</CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-0.5">
            <Label>Enable OIDC sign-in</Label>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {isFieldChanged('general', ['oidc', 'enabled']) && (
              <ChangeIndicator />
            )}
            <Switch
              aria-label="Enable OIDC sign-in"
              checked={workingConfig.settings.general.oidc.enabled}
              onCheckedChange={(checked) =>
                handleSettingChange('general', {
                  oidc: {
                    ...workingConfig.settings.general.oidc,
                    enabled: checked,
                  },
                })
              }
              className={getFieldClasses('general', ['oidc', 'enabled'])}
            />
          </div>
        </div>

        {workingConfig.settings.general.oidc.enabled && (
          <div className="space-y-4 rounded-xl border bg-muted/30 p-4">
            <div className="space-y-2">
              <Label>Issuer URL</Label>
              <div className="flex shrink-0 items-center gap-2">
                <Input
                  aria-label="Issuer URL"
                  value={workingConfig.settings.general.oidc.issuer}
                  onChange={(e) =>
                    handleSettingChange('general', {
                      oidc: {
                        ...workingConfig.settings.general.oidc,
                        issuer: e.target.value,
                      },
                    })
                  }
                  placeholder="https://idp.example.com"
                  className={getFieldClasses('general', ['oidc', 'issuer'])}
                />
                {isFieldChanged('general', ['oidc', 'issuer']) && (
                  <ChangeIndicator />
                )}
              </div>
              <p className="text-pretty text-sm text-muted-foreground">
                Flare discovers the provider&apos;s endpoints from{' '}
                <code>{'{issuer}'}/.well-known/openid-configuration</code>.
              </p>
            </div>

            <div className="space-y-2">
              <Label>Client ID</Label>
              <div className="flex shrink-0 items-center gap-2">
                <Input
                  aria-label="Client ID"
                  value={workingConfig.settings.general.oidc.clientId}
                  onChange={(e) =>
                    handleSettingChange('general', {
                      oidc: {
                        ...workingConfig.settings.general.oidc,
                        clientId: e.target.value,
                      },
                    })
                  }
                  className={getFieldClasses('general', ['oidc', 'clientId'])}
                />
                {isFieldChanged('general', ['oidc', 'clientId']) && (
                  <ChangeIndicator />
                )}
              </div>
            </div>

            <div className="space-y-2">
              <Label>Client secret</Label>
              <div className="flex shrink-0 items-center gap-2">
                <Input
                  aria-label="Client secret"
                  type="password"
                  value={workingConfig.settings.general.oidc.clientSecret}
                  onChange={(e) =>
                    handleSettingChange('general', {
                      oidc: {
                        ...workingConfig.settings.general.oidc,
                        clientSecret: e.target.value,
                      },
                    })
                  }
                  className={getFieldClasses('general', [
                    'oidc',
                    'clientSecret',
                  ])}
                />
                {isFieldChanged('general', ['oidc', 'clientSecret']) && (
                  <ChangeIndicator />
                )}
              </div>
            </div>

            <div className="space-y-2">
              <Label>Sign-in button text</Label>
              <div className="flex shrink-0 items-center gap-2">
                <Input
                  aria-label="Sign-in button text"
                  value={workingConfig.settings.general.oidc.buttonText}
                  onChange={(e) =>
                    handleSettingChange('general', {
                      oidc: {
                        ...workingConfig.settings.general.oidc,
                        buttonText: e.target.value,
                      },
                    })
                  }
                  placeholder="Sign in with SSO"
                  className={getFieldClasses('general', ['oidc', 'buttonText'])}
                />
                {isFieldChanged('general', ['oidc', 'buttonText']) && (
                  <ChangeIndicator />
                )}
              </div>
            </div>

            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0 flex-1 space-y-0.5">
                <Label>Auto-provision users</Label>
                <p className="text-pretty text-sm text-muted-foreground">
                  Create a new account automatically the first time someone
                  signs in through the provider.
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {isFieldChanged('general', ['oidc', 'autoProvision']) && (
                  <ChangeIndicator />
                )}
                <Switch
                  aria-label="Auto-provision users"
                  checked={workingConfig.settings.general.oidc.autoProvision}
                  onCheckedChange={(checked) =>
                    handleSettingChange('general', {
                      oidc: {
                        ...workingConfig.settings.general.oidc,
                        autoProvision: checked,
                      },
                    })
                  }
                  className={getFieldClasses('general', [
                    'oidc',
                    'autoProvision',
                  ])}
                />
              </div>
            </div>

            <p className="text-pretty text-sm text-muted-foreground">
              SSO identities are not automatically linked to existing accounts
              by email. Existing users must use local sign-in or their
              previously linked SSO identity.
            </p>

            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0 flex-1 space-y-0.5">
                <Label>Require verified email</Label>
                <p className="text-pretty text-sm text-muted-foreground">
                  The provider must confirm the address first. Turn off only if
                  you trust every account your provider can create.
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {isFieldChanged('general', [
                  'oidc',
                  'requireEmailVerified',
                ]) && <ChangeIndicator />}
                <Switch
                  aria-label="Require verified email"
                  checked={
                    workingConfig.settings.general.oidc.requireEmailVerified
                  }
                  onCheckedChange={(checked) =>
                    handleSettingChange('general', {
                      oidc: {
                        ...workingConfig.settings.general.oidc,
                        requireEmailVerified: checked,
                      },
                    })
                  }
                  className={getFieldClasses('general', [
                    'oidc',
                    'requireEmailVerified',
                  ])}
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0 flex-1 space-y-0.5">
                <Label>OIDC auto-login</Label>
                <p className="text-pretty text-sm text-muted-foreground">
                  Skip the login form and redirect straight to the provider.
                  Visit <code>{LOCAL_SIGN_IN_PATH}</code> to reach the password
                  login if you get locked out.
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {isFieldChanged('general', ['oidc', 'enforceSso']) && (
                  <ChangeIndicator />
                )}
                <Switch
                  aria-label="OIDC auto-login"
                  checked={workingConfig.settings.general.oidc.enforceSso}
                  onCheckedChange={(checked) =>
                    handleSettingChange('general', {
                      oidc: {
                        ...workingConfig.settings.general.oidc,
                        enforceSso: checked,
                      },
                    })
                  }
                  className={getFieldClasses('general', ['oidc', 'enforceSso'])}
                />
              </div>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

function McpServerCard({
  form,
  buildInfo,
  confirmingAdministrationOff,
  setConfirmingAdministrationOff,
  mcpUrl,
}: {
  form: SettingsForm
  buildInfo: BuildInfo
  confirmingAdministrationOff: boolean
  setConfirmingAdministrationOff: Dispatch<SetStateAction<boolean>>
  mcpUrl: string
}) {
  const {
    can,
    getFieldClasses,
    handleSettingChange,
    isFieldChanged,
    savedConfig,
    workingConfig,
  } = form
  const setAdministration = (administration: boolean) =>
    handleSettingChange('general', {
      mcp: { ...workingConfig.settings.general.mcp, administration },
    })

  return (
    <Card id="mcp-server" className="scroll-mt-28">
      <CardHeader>
        <CardTitle>MCP server</CardTitle>
        <CardDescription className="text-pretty">
          Let AI agents such as Claude Code, Cursor and Codex work with the
          files on this instance.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-0.5">
            <Label>Enable the MCP server</Label>
            <p className="text-pretty text-sm text-muted-foreground">
              Agents can connect and act for an account, once its owner signs
              them in or gives them a token. They can do only what that
              connection and the account&apos;s role allow.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {isFieldChanged('general', ['mcp', 'enabled']) && (
              <ChangeIndicator />
            )}
            <Switch
              aria-label="Enable the MCP server"
              checked={workingConfig.settings.general.mcp.enabled}
              onCheckedChange={(checked) =>
                handleSettingChange('general', {
                  mcp: {
                    ...workingConfig.settings.general.mcp,
                    enabled: checked,
                  },
                })
              }
              className={getFieldClasses('general', ['mcp', 'enabled'])}
            />
          </div>
        </div>
        {workingConfig.settings.general.mcp.enabled && (
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0 flex-1 space-y-0.5">
              <Label htmlFor="mcp-administration">
                Allow administration through MCP
              </Label>
              <p
                id="mcp-administration-description"
                className="text-pretty text-sm text-muted-foreground"
              >
                Agents can be given permission to manage users, roles, other
                accounts&apos; content and instance settings, up to what the
                account&apos;s role allows.
                {!can('administrator') &&
                  ' Only an administrator can change this.'}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {isFieldChanged('general', ['mcp', 'administration']) && (
                <ChangeIndicator />
              )}
              <Switch
                id="mcp-administration"
                aria-describedby="mcp-administration-description"
                checked={workingConfig.settings.general.mcp.administration}
                disabled={!can('administrator')}
                onCheckedChange={(checked) => {
                  // Only a saved grant has anything to take away.
                  if (
                    !checked &&
                    savedConfig.settings.general.mcp.administration
                  )
                    setConfirmingAdministrationOff(true)
                  else setAdministration(checked)
                }}
                className={getFieldClasses('general', [
                  'mcp',
                  'administration',
                ])}
              />
            </div>
            <AlertDialog
              open={confirmingAdministrationOff}
              onOpenChange={setConfirmingAdministrationOff}
            >
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    Turn off administration through MCP?
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    When you save, every agent connection and token loses its
                    administration permissions. Turning this on again does not
                    give them back.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction
                    onClick={() => setAdministration(false)}
                    className={destructiveActionClassName}
                  >
                    Turn off
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        )}
        {workingConfig.settings.general.mcp.enabled && (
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
              <p className="text-pretty text-sm text-muted-foreground">
                Claude and ChatGPT on the web need a public HTTPS address. Local
                clients such as Claude Code, Cursor and VS Code can use this
                one. Links that Flare gives agents use it too.
              </p>
            )}
          </div>
        )}
        <a
          href={agentsGuideUrl(buildInfo)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 rounded-sm text-sm font-medium text-primary underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          Read the agents guide
          <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      </CardContent>
    </Card>
  )
}

function FileStorageCard({ form }: { form: SettingsForm }) {
  const {
    getFieldClasses,
    handleSettingChange,
    isFieldChanged,
    workingConfig,
  } = form
  return (
    <Card id="file-storage" className="scroll-mt-28">
      <CardHeader>
        <CardTitle>File storage</CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="space-y-2">
          <Label>Storage provider</Label>
          <div className="flex shrink-0 items-center gap-2">
            <Select
              value={workingConfig.settings.general.storage.provider}
              onValueChange={(value) =>
                handleSettingChange('general', {
                  storage: {
                    ...workingConfig.settings.general.storage,
                    provider: value as 'local' | 's3',
                  },
                })
              }
            >
              <SelectTrigger
                aria-label="Storage provider"
                className={getFieldClasses('general', ['storage', 'provider'])}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="local">Local storage</SelectItem>
                <SelectItem value="s3">S3 storage</SelectItem>
              </SelectContent>
            </Select>
            {isFieldChanged('general', ['storage', 'provider']) && (
              <ChangeIndicator />
            )}
          </div>
        </div>
        {workingConfig.settings.general.storage.provider === 's3' && (
          <S3Settings form={form} />
        )}
        <MaxUploadSize form={form} />
      </CardContent>
    </Card>
  )
}

function S3Settings({ form }: { form: SettingsForm }) {
  const {
    getFieldClasses,
    handleSettingChange,
    isFieldChanged,
    workingConfig,
  } = form
  return (
    <div className="space-y-4 rounded-xl border bg-muted/30 p-4">
      <div className="space-y-2">
        <Label>S3 bucket</Label>
        <div className="flex shrink-0 items-center gap-2">
          <Input
            aria-label="S3 bucket"
            value={workingConfig.settings.general.storage.s3.bucket}
            onChange={(e) =>
              handleSettingChange('general', {
                storage: {
                  ...workingConfig.settings.general.storage,
                  s3: {
                    ...workingConfig.settings.general.storage.s3,
                    bucket: e.target.value,
                  },
                },
              })
            }
            placeholder="my-bucket"
            className={getFieldClasses('general', ['storage', 's3', 'bucket'])}
          />
          {isFieldChanged('general', ['storage', 's3', 'bucket']) && (
            <ChangeIndicator />
          )}
        </div>
      </div>

      <div className="space-y-2">
        <Label>Region</Label>
        <div className="flex shrink-0 items-center gap-2">
          <Input
            aria-label="Region"
            value={workingConfig.settings.general.storage.s3.region}
            onChange={(e) =>
              handleSettingChange('general', {
                storage: {
                  ...workingConfig.settings.general.storage,
                  s3: {
                    ...workingConfig.settings.general.storage.s3,
                    region: e.target.value,
                  },
                },
              })
            }
            placeholder="us-east-1"
            className={getFieldClasses('general', ['storage', 's3', 'region'])}
          />
          {isFieldChanged('general', ['storage', 's3', 'region']) && (
            <ChangeIndicator />
          )}
        </div>
      </div>

      <div className="space-y-2">
        <Label>Access key ID</Label>
        <div className="flex shrink-0 items-center gap-2">
          <Input
            aria-label="Access key ID"
            type="password"
            value={workingConfig.settings.general.storage.s3.accessKeyId}
            onChange={(e) =>
              handleSettingChange('general', {
                storage: {
                  ...workingConfig.settings.general.storage,
                  s3: {
                    ...workingConfig.settings.general.storage.s3,
                    accessKeyId: e.target.value,
                  },
                },
              })
            }
            placeholder="AKIAXXXXXXXXXXXXXXXX"
            className={getFieldClasses('general', [
              'storage',
              's3',
              'accessKeyId',
            ])}
          />
          {isFieldChanged('general', ['storage', 's3', 'accessKeyId']) && (
            <ChangeIndicator />
          )}
        </div>
      </div>

      <div className="space-y-2">
        <Label>Secret access key</Label>
        <div className="flex shrink-0 items-center gap-2">
          <Input
            aria-label="Secret access key"
            type="password"
            value={workingConfig.settings.general.storage.s3.secretAccessKey}
            onChange={(e) =>
              handleSettingChange('general', {
                storage: {
                  ...workingConfig.settings.general.storage,
                  s3: {
                    ...workingConfig.settings.general.storage.s3,
                    secretAccessKey: e.target.value,
                  },
                },
              })
            }
            className={getFieldClasses('general', [
              'storage',
              's3',
              'secretAccessKey',
            ])}
          />
          {isFieldChanged('general', ['storage', 's3', 'secretAccessKey']) && (
            <ChangeIndicator />
          )}
        </div>
      </div>

      <div className="space-y-2">
        <Label>
          Custom endpoint{' '}
          <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
        <div className="flex shrink-0 items-center gap-2">
          <Input
            aria-label="Custom endpoint (optional)"
            value={workingConfig.settings.general.storage.s3.endpoint || ''}
            onChange={(e) =>
              handleSettingChange('general', {
                storage: {
                  ...workingConfig.settings.general.storage,
                  s3: {
                    ...workingConfig.settings.general.storage.s3,
                    endpoint: e.target.value,
                  },
                },
              })
            }
            placeholder="https://s3.custom-domain.com"
            className={getFieldClasses('general', [
              'storage',
              's3',
              'endpoint',
            ])}
          />
          {isFieldChanged('general', ['storage', 's3', 'endpoint']) && (
            <ChangeIndicator />
          )}
        </div>
        <p className="text-pretty text-sm text-muted-foreground">
          For S3-compatible services like MinIO or DigitalOcean Spaces.
        </p>
      </div>

      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-0.5">
          <Label>Force path style</Label>
          <p className="text-pretty text-sm text-muted-foreground">
            For services that expect endpoint/bucket/key URLs instead of a
            bucket subdomain.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {isFieldChanged('general', ['storage', 's3', 'forcePathStyle']) && (
            <ChangeIndicator />
          )}
          <Switch
            aria-label="Force path style"
            checked={workingConfig.settings.general.storage.s3.forcePathStyle}
            onCheckedChange={(checked) =>
              handleSettingChange('general', {
                storage: {
                  ...workingConfig.settings.general.storage,
                  s3: {
                    ...workingConfig.settings.general.storage.s3,
                    forcePathStyle: checked,
                  },
                },
              })
            }
            className={getFieldClasses('general', [
              'storage',
              's3',
              'forcePathStyle',
            ])}
          />
        </div>
      </div>
    </div>
  )
}

function MaxUploadSize({ form }: { form: SettingsForm }) {
  const {
    getFieldClasses,
    handleSettingChange,
    isFieldChanged,
    workingConfig,
  } = form
  const handleMaxUploadSizeChange = (value: string) => {
    if (!workingConfig?.settings?.general?.storage) return
    const numValue = Number.parseInt(value)
    if (Number.isNaN(numValue)) return

    handleSettingChange('general', {
      storage: {
        ...workingConfig.settings.general.storage,
        maxUploadSize: {
          ...workingConfig.settings.general.storage.maxUploadSize,
          value: numValue,
        },
      },
    })
  }

  return (
    <div className="space-y-2">
      <Label>Maximum upload size</Label>
      <PinnedNote form={form} paths={['general.storage.maxUploadSize']} />
      <Pinned form={form} path="general.storage.maxUploadSize" block>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="flex items-center gap-2">
            <Input
              aria-label="Maximum upload size"
              type="number"
              inputMode="numeric"
              value={workingConfig.settings.general.storage.maxUploadSize.value}
              onChange={(e) => handleMaxUploadSizeChange(e.target.value)}
              placeholder="10"
              className={cn(
                numberFieldClassName,
                getFieldClasses('general', [
                  'storage',
                  'maxUploadSize',
                  'value',
                ])
              )}
            />
            {isFieldChanged('general', [
              'storage',
              'maxUploadSize',
              'value',
            ]) && <ChangeIndicator />}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Select
              value={workingConfig.settings.general.storage.maxUploadSize.unit}
              onValueChange={(value) =>
                handleSettingChange('general', {
                  storage: {
                    ...workingConfig.settings.general.storage,
                    maxUploadSize: {
                      ...workingConfig.settings.general.storage.maxUploadSize,
                      unit: value as 'MB' | 'GB',
                    },
                  },
                })
              }
            >
              <SelectTrigger
                aria-label="Maximum upload size unit"
                className={cn(
                  numberFieldClassName,
                  getFieldClasses('general', [
                    'storage',
                    'maxUploadSize',
                    'unit',
                  ])
                )}
              >
                <SelectValue placeholder="Unit" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="MB">MB</SelectItem>
                <SelectItem value="GB">GB</SelectItem>
              </SelectContent>
            </Select>
            {isFieldChanged('general', [
              'storage',
              'maxUploadSize',
              'unit',
            ]) && <ChangeIndicator />}
          </div>
        </div>
      </Pinned>
      <p className="text-sm text-muted-foreground">
        No role can upload a larger file.
      </p>
    </div>
  )
}

type SizeLimit = { value: number; unit: string }

/** A size in MB or GB, as the storage settings save it. */
function SizeField({
  label,
  limit,
  onChange,
  changed,
  className,
}: {
  label: string
  limit: SizeLimit
  onChange: (limit: SizeLimit) => void
  changed: { value: boolean; unit: boolean }
  className: { value: string; unit: string }
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <div className="flex items-center gap-2">
        <Input
          aria-label={label}
          type="number"
          inputMode="numeric"
          min={1}
          value={limit.value}
          onChange={(event) => {
            const value = Number.parseInt(event.target.value)
            if (!Number.isNaN(value)) onChange({ ...limit, value })
          }}
          className={cn(numberFieldClassName, className.value)}
        />
        {changed.value && <ChangeIndicator />}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Select
          value={limit.unit}
          onValueChange={(unit) => onChange({ ...limit, unit })}
        >
          <SelectTrigger
            aria-label={`${label} unit`}
            className={cn(numberFieldClassName, className.unit)}
          >
            <SelectValue placeholder="Unit" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="MB">MB</SelectItem>
            <SelectItem value="GB">GB</SelectItem>
          </SelectContent>
        </Select>
        {changed.unit && <ChangeIndicator />}
      </div>
    </div>
  )
}

/**
 * The limits every account starts with: the Everyone role's, which live in
 * the instance settings so whoever manages storage can set them. Other roles
 * set their own on the Roles page.
 */
function StorageQuotasCard({ form }: { form: SettingsForm }) {
  const {
    getFieldClasses,
    handleSettingChange,
    isFieldChanged,
    workingConfig,
  } = form
  const storage = workingConfig.settings.general.storage
  const fileLimit = storage.everyoneUploadSize
  const savedFileLimit =
    form.savedConfig.settings.general.storage.everyoneUploadSize
  const setStorage = (changes: Partial<typeof storage>) =>
    handleSettingChange('general', { storage: { ...storage, ...changes } })
  const field = (path: string[]) => ({
    changed: {
      value: isFieldChanged('general', ['storage', ...path, 'value']),
      unit: isFieldChanged('general', ['storage', ...path, 'unit']),
    },
    className: {
      value: getFieldClasses('general', ['storage', ...path, 'value']),
      unit: getFieldClasses('general', ['storage', ...path, 'unit']),
    },
  })

  return (
    <Card id="storage-quotas" className="scroll-mt-28">
      <CardHeader>
        <CardTitle>Everyone</CardTitle>
        <CardDescription>
          Limits for every account. A role can set its own in{' '}
          <Link
            href="/dashboard/roles"
            className="underline underline-offset-4"
          >
            Roles
          </Link>
          .
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <PinnedNote
          form={form}
          paths={[
            'general.storage.everyoneUploadSize',
            'general.storage.quotas.enabled',
            'general.storage.quotas.default',
          ]}
        />
        <Pinned form={form} path="general.storage.everyoneUploadSize" block>
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-4">
              <Label htmlFor="everyone-file-limit">Limit file size</Label>
              <div className="flex shrink-0 items-center gap-2">
                {(fileLimit === null) !== (savedFileLimit === null) && (
                  <ChangeIndicator />
                )}
                <Switch
                  id="everyone-file-limit"
                  checked={fileLimit !== null}
                  onCheckedChange={(checked) =>
                    setStorage({
                      // Turning it back on starts from what was saved.
                      everyoneUploadSize: checked
                        ? (savedFileLimit ?? { value: 25, unit: 'MB' })
                        : null,
                    })
                  }
                />
              </div>
            </div>
            {fileLimit ? (
              <SizeField
                label="Largest file"
                limit={fileLimit}
                onChange={(limit) =>
                  setStorage({
                    everyoneUploadSize: {
                      value: limit.value,
                      unit: limit.unit === 'GB' ? 'GB' : 'MB',
                    },
                  })
                }
                {...field(['everyoneUploadSize'])}
              />
            ) : (
              <p className="text-sm text-muted-foreground">
                Up to the maximum upload size.
              </p>
            )}
          </div>
        </Pinned>
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-4">
            <Label htmlFor="everyone-storage-limit">Limit storage</Label>
            <div className="flex shrink-0 items-center gap-2">
              {isFieldChanged('general', ['storage', 'quotas', 'enabled']) && (
                <ChangeIndicator />
              )}
              <Pinned form={form} path="general.storage.quotas.enabled">
                <Switch
                  id="everyone-storage-limit"
                  checked={storage.quotas.enabled}
                  onCheckedChange={(enabled) =>
                    setStorage({ quotas: { ...storage.quotas, enabled } })
                  }
                  className={getFieldClasses('general', [
                    'storage',
                    'quotas',
                    'enabled',
                  ])}
                />
              </Pinned>
            </div>
          </div>
          {storage.quotas.enabled ? (
            <Pinned form={form} path="general.storage.quotas.default">
              <SizeField
                label="Storage per account"
                limit={storage.quotas.default}
                onChange={(limit) =>
                  setStorage({ quotas: { ...storage.quotas, default: limit } })
                }
                {...field(['quotas', 'default'])}
              />
            </Pinned>
          ) : (
            <p className="text-sm text-muted-foreground">No storage limit.</p>
          )}
        </div>
      </CardContent>
    </Card>
  )
}

function FaviconCard({
  faviconPreviewUrl,
  faviconRemoval,
  hasFaviconChanged,
  isSaving,
  savedFavicon,
  setFaviconPreviewUrl,
  setFaviconRemoval,
  setPendingFaviconFile,
  shownFavicon,
  toast,
}: {
  faviconPreviewUrl: string | null
  faviconRemoval: boolean
  hasFaviconChanged: () => boolean
  isSaving: boolean
  savedFavicon: string | null
  setFaviconPreviewUrl: Dispatch<SetStateAction<string | null>>
  setFaviconRemoval: Dispatch<SetStateAction<boolean>>
  setPendingFaviconFile: Dispatch<SetStateAction<File | null>>
  shownFavicon: string | null
  toast: ReturnType<typeof useToast>['toast']
}) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div className="space-y-1.5">
          <CardTitle>Favicon</CardTitle>
        </div>
        {hasFaviconChanged() && <ChangeIndicator />}
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex min-h-11 items-center justify-between gap-3 rounded-lg border bg-muted/20 px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <img
              src={shownFavicon ?? '/icon.svg'}
              alt=""
              className="h-6 w-6 shrink-0"
            />
            <span className="truncate text-sm text-muted-foreground">
              {faviconPreviewUrl
                ? 'New favicon (unsaved)'
                : faviconRemoval
                  ? 'Flare icon (unsaved)'
                  : savedFavicon
                    ? 'Current favicon'
                    : 'Flare icon'}
            </span>
          </div>
          {shownFavicon && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isSaving}
              aria-label="Remove favicon"
              onClick={() => {
                if (faviconPreviewUrl) URL.revokeObjectURL(faviconPreviewUrl)
                setFaviconPreviewUrl(null)
                setPendingFaviconFile(null)
                setFaviconRemoval(savedFavicon !== null)
              }}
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
                <p className="text-pretty text-sm text-muted-foreground">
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
                onChange={async (e) => {
                  const file = e.target.files?.[0]
                  // Lets the same file be chosen again after Remove.
                  e.target.value = ''
                  if (!file) return

                  const problem = faviconProblem(file)
                  if (problem) {
                    toast({
                      title: problem.title,
                      description: problem.message,
                      variant: 'destructive',
                    })
                    return
                  }

                  try {
                    if (faviconPreviewUrl) {
                      URL.revokeObjectURL(faviconPreviewUrl)
                    }

                    const previewUrl = URL.createObjectURL(file)
                    setFaviconPreviewUrl(previewUrl)

                    setPendingFaviconFile(file)
                    setFaviconRemoval(false)
                  } catch (error) {
                    console.error('Failed to handle favicon:', error)
                    toast({
                      title: 'Couldn’t read that file',
                      variant: 'destructive',
                    })
                  }
                }}
              />
            </label>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}

function ClassicColors({ form }: { form: SettingsForm }) {
  const { handleSettingChange, workingConfig } = form
  const handleCustomColorsChange = (colors: Partial<ColorConfig>) => {
    handleSettingChange('appearance', {
      customColors: {
        ...workingConfig.settings.appearance.customColors,
        ...colors,
      },
    })
  }

  return (
    <details className="rounded-xl border bg-card p-5" id="classic-colors">
      <summary className="cursor-pointer text-sm font-medium">
        Classic color controls
      </summary>
      <p className="my-4 text-sm text-muted-foreground">
        {workingConfig.settings.customization.published.theme.enabled
          ? 'The published studio theme sets the colors. To use these, turn off Use studio theme and publish.'
          : 'One palette for light and dark. For separate light and dark designs, use the studio theme above.'}
      </p>
      <fieldset
        disabled={workingConfig.settings.customization.published.theme.enabled}
        className="min-w-0 disabled:opacity-50"
      >
        <ThemeCustomizer
          livePreview={false}
          onColorChange={handleCustomColorsChange}
          initialColors={workingConfig.settings.appearance.customColors}
        />
      </fieldset>
      <p className="mt-4 text-xs text-muted-foreground">
        These apply when you save settings. Studio changes publish separately
        above.
      </p>
    </details>
  )
}

function CustomStyles({
  form,
  cssEditorOpen,
  setCssEditorOpen,
  htmlEditorOpen,
  setHtmlEditorOpen,
}: {
  form: SettingsForm
  cssEditorOpen: boolean
  setCssEditorOpen: Dispatch<SetStateAction<boolean>>
  htmlEditorOpen: boolean
  setHtmlEditorOpen: Dispatch<SetStateAction<boolean>>
}) {
  const { can, handleSettingChange, isFieldChanged, workingConfig } = form
  return (
    <>
      {can(CUSTOM_STYLES_PERMISSION) && (
        <details
          id="advanced-styles"
          className="scroll-mt-28 rounded-xl border bg-card p-5"
        >
          <summary className="cursor-pointer text-sm font-medium">
            Custom CSS and HTML
          </summary>
          <p className="mt-2 text-sm text-muted-foreground">
            These apply when you save settings.
          </p>
          <div className="mt-5 space-y-6">
            <Card>
              <CardHeader className="flex-row items-start justify-between gap-4 space-y-0">
                <div className="min-w-0 space-y-1.5">
                  <CardTitle className="flex items-center gap-2">
                    Custom CSS
                    {isFieldChanged('advanced', ['customCSS']) && (
                      <ChangeIndicator />
                    )}
                  </CardTitle>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  aria-expanded={cssEditorOpen}
                  aria-label={`${cssEditorOpen ? 'Close' : 'Open'} editor for Custom CSS`}
                  onClick={() => setCssEditorOpen(!cssEditorOpen)}
                >
                  <Code aria-hidden="true" />
                  {cssEditorOpen ? 'Close editor' : 'Open editor'}
                </Button>
              </CardHeader>
              {cssEditorOpen && (
                <CardContent>
                  <Card
                    className={`rounded-xl ${isFieldChanged('advanced', ['customCSS']) ? 'border-primary' : ''}`}
                  >
                    <CardContent className="pt-6">
                      <CodeMirror
                        value={workingConfig.settings.advanced.customCSS}
                        height="200px"
                        extensions={[css()]}
                        onChange={(value) => {
                          handleSettingChange('advanced', {
                            customCSS: value,
                          })
                        }}
                        theme="dark"
                        className="border rounded-md"
                      />
                    </CardContent>
                  </Card>
                </CardContent>
              )}
            </Card>
            <Card>
              <CardHeader className="flex-row items-start justify-between gap-4 space-y-0">
                <div className="min-w-0 space-y-1.5">
                  <CardTitle className="flex items-center gap-2">
                    Head HTML
                    {isFieldChanged('advanced', ['customHead']) && (
                      <ChangeIndicator />
                    )}
                  </CardTitle>
                  <CardDescription className="text-pretty">
                    Added to the head of every page.
                  </CardDescription>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  aria-expanded={htmlEditorOpen}
                  aria-label={`${htmlEditorOpen ? 'Close' : 'Open'} editor for Head HTML`}
                  onClick={() => setHtmlEditorOpen(!htmlEditorOpen)}
                >
                  <FileCode aria-hidden="true" />
                  {htmlEditorOpen ? 'Close editor' : 'Open editor'}
                </Button>
              </CardHeader>
              {htmlEditorOpen && (
                <CardContent>
                  <Card
                    className={`rounded-xl ${isFieldChanged('advanced', ['customHead']) ? 'border-primary' : ''}`}
                  >
                    <CardContent className="pt-6">
                      <CodeMirror
                        value={workingConfig.settings.advanced.customHead}
                        height="200px"
                        extensions={[html()]}
                        onChange={(value) => {
                          handleSettingChange('advanced', {
                            customHead: value,
                          })
                        }}
                        theme="dark"
                        className="border rounded-md"
                      />
                    </CardContent>
                  </Card>
                </CardContent>
              )}
            </Card>
          </div>
        </details>
      )}
    </>
  )
}

function RecoveryNotice() {
  return (
    <Alert variant="info" role="status">
      <InfoIcon aria-hidden="true" />
      <AlertDescription>
        Appearance recovery is active. Custom CSS and head HTML are disabled on
        this page.{' '}
        <RecoveryLink
          href="/dashboard/settings?section=appearance"
          className="underline underline-offset-4"
        >
          Return to your live appearance
        </RecoveryLink>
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

/** Floats over the page while there are unsaved settings. */
function UnsavedSettingsBar({
  description,
  busy,
  isSaving,
  onDiscard,
  onSave,
}: {
  description: string
  busy: boolean
  isSaving: boolean
  onDiscard: () => void
  onSave: () => void
}) {
  // The bar is portaled into the body, which only exists in the browser.
  const hydrated = useHydrated()
  if (!hydrated) return null
  return createPortal(
    <SaveBar
      role="status"
      tone="unsaved"
      title="Unsaved changes"
      description={description}
      className="fixed inset-x-4 bottom-4 z-40 mx-auto max-w-3xl bg-overlay shadow-xl shadow-black/20 dark:shadow-black/60"
    >
      <Button variant="outline" onClick={onDiscard} disabled={busy}>
        <XCircle aria-hidden="true" />
        Discard
      </Button>
      <Button onClick={onSave} disabled={busy}>
        {isSaving ? (
          <Icons.spinner className="animate-spin" aria-hidden="true" />
        ) : (
          <Save aria-hidden="true" />
        )}
        {isSaving ? 'Saving…' : 'Save settings'}
      </Button>
    </SaveBar>,
    document.body
  )
}

type UploadDefaults =
  FlareConfig['settings']['general']['storage']['uploadDefaults']

const UPLOAD_DEFAULT_FIELDS: {
  key: keyof UploadDefaults
  label: string
  options: [string, string][]
}[] = [
  {
    key: 'visibility',
    label: 'New uploads are',
    options: [
      ['PUBLIC', 'Public'],
      ['PRIVATE', 'Private'],
    ],
  },
  {
    key: 'randomizeFileUrls',
    label: 'Names in links',
    options: [
      ['false', 'Original name'],
      ['true', 'Random'],
    ],
  },
  {
    key: 'expiration',
    label: 'Expire after',
    options: [
      ['DISABLED', 'Never'],
      ['HOUR', 'One hour'],
      ['DAY', 'One day'],
      ['WEEK', 'One week'],
      ['MONTH', 'One month'],
    ],
  },
  {
    key: 'expiryAction',
    label: 'When a file expires',
    options: [
      ['DELETE', 'Delete file'],
      ['SET_PRIVATE', 'Set to private'],
    ],
  },
]

/**
 * What every account's uploads start as until the account, an upload
 * profile or the upload itself chooses otherwise.
 */
function UploadDefaultsCard({
  form,
  followers,
}: {
  form: SettingsForm
  followers: { following: number; total: number } | null
}) {
  const {
    getFieldClasses,
    handleSettingChange,
    isFieldChanged,
    workingConfig,
  } = form
  const storage = workingConfig.settings.general.storage
  const defaults = storage.uploadDefaults
  return (
    <Card id="upload-defaults" className="scroll-mt-28">
      <CardHeader>
        <CardTitle>Defaults for new uploads</CardTitle>
        <CardDescription>
          For accounts that haven’t chosen their own in Profile. Upload profiles
          and each upload can still change them.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <PinnedNote
          form={form}
          paths={UPLOAD_DEFAULT_FIELDS.map(
            ({ key }) => `general.storage.uploadDefaults.${key}` as const
          )}
        />
        {UPLOAD_DEFAULT_FIELDS.map(({ key, label, options }) => {
          const path = ['storage', 'uploadDefaults', key]
          const id = `upload-default-${key}`
          return (
            <div
              key={key}
              className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
            >
              <Label htmlFor={id}>{label}</Label>
              <div className="flex items-center gap-2 sm:w-56 sm:shrink-0">
                <Pinned
                  form={form}
                  path={`general.storage.uploadDefaults.${key}`}
                >
                  <Select
                    value={String(defaults[key])}
                    onValueChange={(value) =>
                      handleSettingChange('general', {
                        storage: {
                          ...storage,
                          uploadDefaults: {
                            ...defaults,
                            [key]:
                              key === 'randomizeFileUrls'
                                ? value === 'true'
                                : value,
                          },
                        },
                      })
                    }
                  >
                    <SelectTrigger
                      id={id}
                      className={cn('w-full', getFieldClasses('general', path))}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {options.map(([value, text]) => (
                        <SelectItem key={value} value={value}>
                          {text}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Pinned>
                {isFieldChanged('general', path) && <ChangeIndicator />}
              </div>
            </div>
          )
        })}
        {followers && (
          <p className="text-sm text-muted-foreground">
            {followers.following} of {followers.total}{' '}
            {followers.total === 1 ? 'account follows' : 'accounts follow'} all
            of these. The others chose some of their own.
          </p>
        )}
      </CardContent>
    </Card>
  )
}
