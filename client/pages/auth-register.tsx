import { AuthShell } from '@/components/auth/auth-shell'
import { RegisterForm } from '@/components/auth/register-form'
import { Button } from '@/components/ui/button'

import { SIGN_IN_PATH } from '@/lib/auth/sign-in'
import Link from '@/lib/router/link'

import type { RegisterPageData } from '../bootstrap'

export default function AuthRegisterPage({ data }: { data: RegisterPageData }) {
  if (data.mode === 'invite') {
    const instance = data.instanceName || 'Flare'
    return (
      <AuthShell
        title="You’re invited"
        description={
          data.inviterName
            ? `${data.inviterName} invited you to join ${instance}.`
            : `You’re invited to join ${instance}.`
        }
      >
        <RegisterForm
          invite={data.invite}
          inviteRoles={data.inviteRoles}
          verificationRequired={data.verificationRequired}
        />
      </AuthShell>
    )
  }

  if (data.mode === 'open-invalid-invite') {
    return (
      <AuthShell title="Create an account">
        <RegisterForm
          notice={
            data.notice ??
            (data.message
              ? `${data.message} You can still create an account without it.`
              : undefined)
          }
          verificationRequired={data.verificationRequired}
        />
      </AuthShell>
    )
  }

  if (data.mode === 'closed-invalid-invite') {
    return (
      <AuthShell
        title="Invite unavailable"
        description={
          data.message
            ? `${data.message} Ask the person who invited you for a new link.`
            : 'Ask the person who invited you for a new link.'
        }
      >
        <Button asChild className="h-11 w-full">
          <Link href={SIGN_IN_PATH}>Go to sign in</Link>
        </Button>
      </AuthShell>
    )
  }

  return (
    <AuthShell title="Create an account">
      <RegisterForm verificationRequired={data.verificationRequired} />
    </AuthShell>
  )
}
