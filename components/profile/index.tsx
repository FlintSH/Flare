'use client'

import { type MouseEvent, useCallback } from 'react'

import { useRouter } from 'next/navigation'

import { ProfileClientProps } from '@/types/components/profile'
import {
  Database,
  MessageSquareShare,
  Plug,
  Puzzle,
  Upload,
  UserPlus,
  UserRound,
} from 'lucide-react'

import { PersonalAppearanceSettings } from '@/components/customization/personal-appearance-settings'
import { PersonalEmbedSettings } from '@/components/embeds/personal-embed-settings'
import { IntegrationsPanel } from '@/components/integrations/integrations-panel'
import { InviteManager } from '@/components/invites/invite-manager'
import { ProfilePlugins } from '@/components/plugins/profile-plugins'
import {
  PreferencesPanel,
  PreferencesShell,
} from '@/components/preferences/preferences-shell'
import { PermissionGate } from '@/components/roles/permission-gate'
import { RoleBadges } from '@/components/roles/role-badges'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { ProfileManager } from '@/components/upload-profiles/profile-manager'

import { allows } from '@/lib/permissions/actions'
import {
  PROFILE_SECTIONS,
  PROFILE_SECTION_ALIASES,
} from '@/lib/preferences/navigation'

import { usePermissions } from '@/hooks/use-permissions'
import { usePreferenceSection } from '@/hooks/use-preference-section'

import { ProfileAccount } from './account'
import { ProfileExport } from './export'
import { LogoutButton } from './logout-button'
import { ProfileDeleteAccount } from './profile-delete-account'
import { ProfileUploadDefaults } from './profile-upload-defaults'
import { ProfileSecurity } from './security'
import { ProfileSessions } from './security/profile-sessions'
import { SignInSecurity } from './security/sign-in-security'
import { ProfileStorage } from './storage'
import { ProfileTools } from './tools'

const sections = [
  {
    id: 'account',
    title: 'Account',
    description: 'Name, password, sessions, theme',
    icon: UserRound,
  },
  {
    id: 'uploads',
    title: 'Uploads',
    description: 'Screenshot tools, profiles, defaults',
    icon: Upload,
  },
  {
    id: 'embeds',
    title: 'Embeds',
    description: 'Link previews in chat apps',
    icon: MessageSquareShare,
  },
  {
    id: 'integrations',
    title: 'Integrations',
    description: 'API tokens and webhooks',
    icon: Plug,
  },
  {
    id: 'plugins',
    title: 'Plugins',
    description: 'What runs on your files',
    icon: Puzzle,
  },
  {
    id: 'invites',
    title: 'Invites',
    description: 'Links that let people join',
    icon: UserPlus,
  },
  {
    id: 'data',
    title: 'Your data',
    description: 'Storage, export, delete account',
    icon: Database,
  },
] as const

export function ProfileClient({
  user,
  quotasEnabled,
  formattedQuota,
  formattedUsed,
  usagePercentage,
  initialSection,
  initialPreference,
  initialEmbed,
  appearance,
  plugins,
}: ProfileClientProps) {
  const { can, user: sessionUser } = usePermissions()
  const router = useRouter()
  const [activeSection, setSection] = usePreferenceSection(
    PROFILE_SECTIONS,
    initialSection,
    PROFILE_SECTION_ALIASES
  )
  const handleRefresh = useCallback(() => router.refresh(), [router])
  const accountShortcuts = [
    ...(can('profile.update')
      ? [{ title: 'Identity', anchor: 'profile-identity' }]
      : []),
    { title: 'Sign-in security', anchor: 'sign-in-security' },
    { title: 'Active sessions', anchor: 'active-sessions' },
    { title: 'Login history', anchor: 'login-history' },
    ...(can('profile.update')
      ? [{ title: 'Password', anchor: 'password' }]
      : []),
    ...(can('appearance.personal')
      ? [{ title: 'Appearance', anchor: 'workspace-appearance' }]
      : []),
  ]

  const focusAccountAnchor = (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return
    // Native fragments keep bookmarkable URLs and Back/Forward behavior.
    // A target card also receives keyboard focus, rather than leaving focus
    // on a shortcut now several screens above the selected setting.
    const target = document.getElementById(event.currentTarget.hash.slice(1))
    if (!target) return
    target.tabIndex = -1
    target.focus({ preventScroll: true })
  }

  const visibleSections = sections.filter((section) =>
    section.id === 'uploads'
      ? can('files.upload') || can('uploadProfiles.manage')
      : section.id === 'embeds'
        ? can('files.share')
        : section.id === 'integrations'
          ? can('tokens.manage') || can('webhooks.manage')
          : section.id === 'plugins'
            ? plugins !== null
            : section.id === 'invites'
              ? can('invites.create')
              : true
  )
  const displayedSection = visibleSections.some(
    (section) => section.id === activeSection
  )
    ? activeSection
    : 'account'

  return (
    <PreferencesShell
      title="Profile"
      sections={visibleSections}
      activeSection={displayedSection}
      onSectionChange={setSection}
      actions={<LogoutButton />}
    >
      <PreferencesPanel active={displayedSection === 'account'}>
        <nav aria-label="Account shortcuts" className="flex flex-wrap gap-2">
          {accountShortcuts.map((shortcut) => (
            <a
              key={shortcut.anchor}
              href={`#${shortcut.anchor}`}
              onClick={focusAccountAnchor}
              className="inline-flex min-h-11 items-center rounded-lg border border-border/70 px-3 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:min-h-9"
            >
              {shortcut.title}
            </a>
          ))}
        </nav>
        <PermissionGate permission="profile.update">
          <Card
            id="profile-identity"
            tabIndex={-1}
            className="scroll-mt-28 outline-none"
          >
            <CardHeader>
              <CardTitle>Identity</CardTitle>
              <CardDescription>
                The name and photo people see when you share.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ProfileAccount user={user} onUpdate={handleRefresh} />
            </CardContent>
          </Card>
        </PermissionGate>
        <SignInSecurity />
        <ProfileSessions />
        <PermissionGate permission="profile.update">
          <Card
            id="password"
            tabIndex={-1}
            className="scroll-mt-28 outline-none"
          >
            <CardHeader>
              <CardTitle>Password</CardTitle>
            </CardHeader>
            <CardContent>
              <ProfileSecurity onUpdate={handleRefresh} />
            </CardContent>
          </Card>
        </PermissionGate>
        <PermissionGate permission="appearance.personal">
          <div
            id="workspace-appearance"
            tabIndex={-1}
            className="scroll-mt-28 outline-none"
          >
            <PersonalAppearanceSettings initialPreference={initialPreference} />
          </div>
        </PermissionGate>
        <div className="space-y-2 border-t pt-4 text-sm text-muted-foreground">
          <p>Your roles. Ask an administrator to change them.</p>
          <RoleBadges roles={user.roles} />
        </div>
      </PreferencesPanel>

      <PreferencesPanel active={displayedSection === 'uploads'}>
        <div className="space-y-8">
          {allows(sessionUser, 'uploaderTools') && (
            <Card id="upload-tools" className="scroll-mt-28">
              <CardHeader>
                <CardTitle>Screenshot tools</CardTitle>
                <CardDescription className="text-pretty">
                  Each download includes your upload token and uses your default
                  upload profile. Keep it private.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <ProfileTools
                  onOpenIntegrations={() =>
                    setSection('integrations', { updateHistory: false })
                  }
                />
              </CardContent>
            </Card>
          )}
          <PermissionGate permission="uploadProfiles.manage">
            <ProfileManager embedded />
          </PermissionGate>
          <PermissionGate permission="profile.update">
            <Card id="upload-defaults" className="scroll-mt-28">
              <CardHeader>
                <CardTitle>Upload defaults</CardTitle>
                <CardDescription>
                  Every upload starts from these. A profile or a single upload
                  can override them.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <ProfileUploadDefaults user={user} onUpdate={handleRefresh} />
              </CardContent>
            </Card>
          </PermissionGate>
        </div>
      </PreferencesPanel>

      <PreferencesPanel active={displayedSection === 'embeds'}>
        <PersonalEmbedSettings
          initial={initialEmbed}
          appearance={appearance}
          // The name crawlers are given for an account without one.
          uploader={user.name || 'Anonymous'}
        />
      </PreferencesPanel>

      <PreferencesPanel active={displayedSection === 'integrations'}>
        <IntegrationsPanel
          embedded
          active={displayedSection === 'integrations'}
          onSetupTool={() => setSection('uploads', { updateHistory: false })}
        />
      </PreferencesPanel>

      {plugins && (
        <PreferencesPanel active={displayedSection === 'plugins'}>
          <ProfilePlugins initial={plugins} />
        </PreferencesPanel>
      )}

      <PreferencesPanel active={displayedSection === 'invites'}>
        <Card>
          <CardContent className="p-4 sm:p-6">
            <InviteManager context="profile" />
          </CardContent>
        </Card>
      </PreferencesPanel>

      <PreferencesPanel active={displayedSection === 'data'}>
        <div className="space-y-6">
          <Card id="storage" className="scroll-mt-28">
            <CardHeader>
              <CardTitle>Storage</CardTitle>
            </CardHeader>
            <CardContent>
              <ProfileStorage
                quotasEnabled={quotasEnabled}
                formattedQuota={formattedQuota}
                formattedUsed={formattedUsed}
                usagePercentage={usagePercentage}
                fileCount={user.fileCount}
                shortUrlCount={user.shortUrlCount}
              />
            </CardContent>
          </Card>
          {allows(sessionUser, 'exportAccount') && (
            <Card id="export" className="scroll-mt-28">
              <CardHeader>
                <CardTitle>Export</CardTitle>
                <CardDescription>
                  A ZIP of your uploaded files and account information.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <ProfileExport />
              </CardContent>
            </Card>
          )}
          <PermissionGate permission="profile.update">
            <Card id="delete-account" className="scroll-mt-28 border-danger/30">
              <CardHeader>
                <CardTitle>Delete your account</CardTitle>
                <CardDescription>
                  Permanently remove your account and its data. Export anything
                  you want to keep first.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <ProfileDeleteAccount />
              </CardContent>
            </Card>
          </PermissionGate>
        </div>
      </PreferencesPanel>
    </PreferencesShell>
  )
}
