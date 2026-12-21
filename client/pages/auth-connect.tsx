import { ArrowRight } from 'lucide-react'

import { AuthShell } from '@/components/auth/auth-shell'
import { ConnectForm } from '@/components/auth/connect-form'
import { Button } from '@/components/ui/button'

import Link from '@/lib/router/link'

import type { ConnectPageData } from '../bootstrap'

export default function AuthConnectPage({ data }: { data: ConnectPageData }) {
  if (
    !data.valid ||
    !data.request ||
    !data.destination ||
    data.account === undefined
  ) {
    return (
      <AuthShell
        title="Start the connection again"
        description="This request is invalid or expired. Reconnect from your agent."
      >
        <Button asChild className="h-11 w-full">
          <Link href="/dashboard">
            Go to your files
            <ArrowRight aria-hidden="true" />
          </Link>
        </Button>
      </AuthShell>
    )
  }

  const allowed = data.available !== null && data.available !== undefined
  return (
    <AuthShell
      title="Connect an agent"
      description={
        allowed
          ? 'Only allow a connection you started yourself.'
          : 'Ask an administrator for permission to connect agents.'
      }
    >
      <ConnectForm
        request={data.request}
        clientName={data.clientName ?? 'Agent'}
        destination={data.destination}
        account={data.account}
        available={data.available ?? null}
        ceiling={data.ceiling ?? []}
      />
    </AuthShell>
  )
}
