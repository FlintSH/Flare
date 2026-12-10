'use client'

import { useCallback } from 'react'

import { useRouter } from 'next/navigation'

import { ProfileClientProps } from '@/types/components/profile'
import {
  Database,
  MessageSquareShare,
  Plug,
  ShieldCheck,
  Upload,
  UserPlus,
  UserRound,
} from 'lucide-react'

import { PersonalEmbedSettings } from '@/components/embeds/personal-embed-settings'
import { IntegrationsPanel } from '@/components/integrations/integrations-panel'
import { InviteManager } from '@/components/invites/invite-manager'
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

import { allows } from '@/lib/permissions/actions'
import {
  PROFILE_ANCHOR_ALIASES,
  PROFILE_SECTIONS,
  PROFILE_SECTION_ALIASES,
} from '@/lib/preferences/navigation'
import { cn } from '@/lib/utils'

import { usePermissions } from '@/hooks/use-permissions'
import { usePreferenceSection } from '@/hooks/use-preference-section'

import { ProfileAccount } from './account'
import { VanityUrl } from './account/vanity-url'
import { ProfileExport } from './export'
import { LogoutButton } from './logout-button'
import { ProfileDeleteAccount } from './profile-delete-account'
import { ProfileSecurity } from './security'
import { ProfileSessions } from './security/profile-sessions'
import { SignInSecurity } from './security/sign-in-security'
import { ProfileStorage } from './storage'
import { UploadsSection } from './uploads-section'

const sections = [
  {
    id: 'account',
    title: 'Account',
    description: 'Name, photo, email',
    icon: UserRound,
  },
  {
    id: 'security',
    title: 'Security',
    description: 'Password, two-factor, sessions',
    icon: ShieldCheck,
  },
  {
    id: 'uploads',
    title: 'Uploads',
    description: 'Default settings and profiles',
    icon: Upload,
  },
  {
    id: 'integrations',
    title: 'Integrations',
    description: 'Tools, tokens, webhooks',
    icon: Plug,
  },
  {
    id: 'embeds',
    title: 'Embeds',
    description: 'Link previews in chat apps',
    icon: MessageSquareShare,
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
  initialEmbed,
  appearance,
  invitesInUsers,
  uploadBase,
}: ProfileClientProps) {
  const { can, user: sessionUser } = usePermissions()
  const router = useRouter()
  const [activeSection, setSection] = usePreferenceSection(
    PROFILE_SECTIONS,
    initialSection,
    PROFILE_SECTION_ALIASES,
    PROFILE_ANCHOR_ALIASES
  )
  const handleRefresh = useCallback(() => router.refresh(), [router])

  const visibleSections = sections.filter((section) =>
    section.id === 'uploads'
      ? can('uploadProfiles.manage') ||
        (can('files.upload') && can('profile.update'))
      : section.id === 'embeds'
        ? can('files.share')
        : section.id === 'integrations'
          ? can('tokens.manage') || can('webhooks.manage')
          : section.id === 'invites'
            ? can('invites.create') && !invitesInUsers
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
        <PermissionGate permission="profile.update">
          <Card id="profile-identity" className="scroll-mt-28">
            <CardHeader>
              <CardTitle>Identity</CardTitle>
              <CardDescription>
                The name and photo people see when you share.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div>
                <ProfileAccount user={user} onUpdate={handleRefresh} />
              </div>
              <div className="border-t pt-6">
                <VanityUrl user={user} onUpdate={handleRefresh} />
              </div>
            </CardContent>
          </Card>
        </PermissionGate>
        <div
          className={cn(
            'space-y-2 text-sm text-muted-foreground',
            can('profile.update') && 'border-t pt-4'
          )}
        >
          <p>
            Your roles.
            {/* Whoever assigns roles knows where they change. */}
            {!can('users.roles') && ' Ask an administrator to change them.'}
          </p>
          <RoleBadges roles={user.roles} />
        </div>
      </PreferencesPanel>

      <PreferencesPanel active={displayedSection === 'security'}>
        <SignInSecurity />
        <PermissionGate permission="profile.update">
          <Card id="password" className="scroll-mt-28">
            <CardHeader>
              <CardTitle>Password</CardTitle>
            </CardHeader>
            <CardContent>
              <ProfileSecurity onUpdate={handleRefresh} />
            </CardContent>
          </Card>
        </PermissionGate>
        <ProfileSessions />
      </PreferencesPanel>

      <PreferencesPanel active={displayedSection === 'uploads'}>
        <UploadsSection user={user} onUpdate={handleRefresh} />
      </PreferencesPanel>

      <PreferencesPanel active={displayedSection === 'integrations'}>
        <IntegrationsPanel
          embedded
          active={displayedSection === 'integrations'}
          uploadBase={uploadBase}
        />
      </PreferencesPanel>

      <PreferencesPanel active={displayedSection === 'embeds'}>
        <PersonalEmbedSettings
          initial={initialEmbed}
          appearance={appearance}
          // The name crawlers are given for an account without one.
          uploader={user.name || 'Anonymous'}
        />
      </PreferencesPanel>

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
