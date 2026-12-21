'use client'

import { Suspense, lazy, useCallback } from 'react'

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
import { Skeleton } from '@/components/ui/skeleton'

import { allows } from '@/lib/permissions/actions'
import {
  PROFILE_ANCHOR_ALIASES,
  PROFILE_SECTIONS,
  PROFILE_SECTION_ALIASES,
} from '@/lib/preferences/navigation'
import { useRouter } from '@/lib/router/navigation'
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

const SectionFallback = () => <Skeleton className="h-48 w-full rounded-xl" />

const IntegrationsPanel = lazy(() =>
  import('@/components/integrations/integrations-panel').then((module) => ({
    default: module.IntegrationsPanel,
  }))
)

const UploadsSection = lazy(() =>
  import('./uploads-section').then((module) => ({
    default: module.UploadsSection,
  }))
)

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
  const permissions = usePermissions()
  const { can } = permissions
  const router = useRouter()
  const [activeSection, setSection] = usePreferenceSection(
    PROFILE_SECTIONS,
    initialSection,
    PROFILE_SECTION_ALIASES,
    PROFILE_ANCHOR_ALIASES
  )
  const handleRefresh = useCallback(() => router.refresh(), [router])

  const { visibleSections, exportAccount } = profileSections(
    permissions,
    invitesInUsers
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
                Shared files may show your name and avatar.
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
        <Suspense fallback={<SectionFallback />}>
          <UploadsSection user={user} onUpdate={handleRefresh} />
        </Suspense>
      </PreferencesPanel>

      <PreferencesPanel active={displayedSection === 'integrations'}>
        <Suspense fallback={<SectionFallback />}>
          <IntegrationsPanel
            embedded
            active={displayedSection === 'integrations'}
            uploadBase={uploadBase}
          />
        </Suspense>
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
          {exportAccount && (
            <Card id="export" className="scroll-mt-28">
              <CardHeader>
                <CardTitle>Export</CardTitle>
                <CardDescription>
                  Your files and account details in a ZIP.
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
                  This permanently deletes your account and its data.
                  {exportAccount && ' Export what you need first.'}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <ProfileDeleteAccount canExport={exportAccount} />
              </CardContent>
            </Card>
          </PermissionGate>
        </div>
      </PreferencesPanel>
    </PreferencesShell>
  )
}

function profileSections(
  { can, user: sessionUser }: ReturnType<typeof usePermissions>,
  invitesInUsers: ProfileClientProps['invitesInUsers']
) {
  // Describe only the cards this account can open.
  const editProfile = can('profile.update')
  const exportAccount = allows(sessionUser, 'exportAccount')
  const tools = allows(sessionUser, 'uploaderTools')
  const tokens = can('tokens.manage')
  const webhooks = can('webhooks.manage')
  const profiles = can('uploadProfiles.manage')
  const sections = [
    {
      id: 'account',
      title: 'Account',
      description: editProfile
        ? 'Name, photo, email, vanity URL'
        : 'Your roles',
      icon: UserRound,
    },
    {
      id: 'security',
      title: 'Security',
      description: editProfile
        ? 'Passkeys, 2FA, password, sessions'
        : 'Passkeys, 2FA, sessions',
      icon: ShieldCheck,
    },
    {
      id: 'uploads',
      title: 'Uploads',
      description: profiles ? 'Defaults and profiles' : 'Upload defaults',
      icon: Upload,
    },
    {
      id: 'integrations',
      title: 'Integrations',
      description: tokens
        ? [
            tools && 'Tools',
            tools ? 'tokens' : 'API tokens',
            webhooks && 'webhooks',
          ]
            .filter(Boolean)
            .join(', ')
        : 'Webhooks and delivery history',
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
      description: 'Invite links',
      icon: UserPlus,
    },
    {
      id: 'data',
      title: 'Your data',
      description: [
        'Storage',
        exportAccount && 'export',
        editProfile && 'delete account',
      ]
        .filter(Boolean)
        .join(', '),
      icon: Database,
    },
  ] as const

  const visibleSections = sections.filter((section) =>
    section.id === 'uploads'
      ? profiles || (can('files.upload') && editProfile)
      : section.id === 'embeds'
        ? can('files.share')
        : section.id === 'integrations'
          ? tokens || webhooks
          : section.id === 'invites'
            ? can('invites.create') && !invitesInUsers
            : true
  )
  return { visibleSections, exportAccount }
}
