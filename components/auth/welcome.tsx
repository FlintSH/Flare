import Link from 'next/link'

import { InstanceBrand } from '@/components/customization/instance-brand'
import { InstancePageLinks } from '@/components/instance-pages/published-pages'
import { DynamicBackground } from '@/components/layout/dynamic-background'
import { Button } from '@/components/ui/button'

import { SIGN_IN_PATH } from '@/lib/auth/sign-in'

import { WelcomeTagline } from './welcome-tagline'

/**
 * The front door for signed-out visitors when the instance chose a welcome
 * page: its brand and tagline from the published appearance, and the way in.
 */
export function Welcome({
  registrationsEnabled,
  disabledMessage,
}: {
  registrationsEnabled: boolean
  disabledMessage: string
}) {
  return (
    <main className="relative isolate flex min-h-dvh flex-col overflow-hidden">
      <DynamicBackground />
      <div className="relative z-10 flex flex-1 flex-col items-center justify-center px-4 py-16 text-center">
        <h1 className="flex max-w-full justify-center">
          <InstanceBrand
            className="flex-col gap-4"
            iconClassName="h-16 w-16 sm:h-20 sm:w-20"
            textClassName="text-3xl font-semibold tracking-tight sm:text-4xl"
          />
        </h1>
        <WelcomeTagline />
        <div className="mt-8 flex w-full max-w-xs flex-col gap-3 sm:max-w-none sm:flex-row sm:justify-center">
          <Button size="lg" asChild>
            <Link href={SIGN_IN_PATH}>Sign in</Link>
          </Button>
          {registrationsEnabled && (
            <Button size="lg" variant="outline" asChild>
              <Link href="/auth/register">Create an account</Link>
            </Button>
          )}
        </div>
        {!registrationsEnabled && (
          <p className="mt-5 max-w-sm text-balance text-sm leading-relaxed text-muted-foreground">
            {disabledMessage ||
              'Registration is closed. Contact your administrator for an account.'}
          </p>
        )}
      </div>
      <InstancePageLinks className="relative z-10 justify-center pb-8" />
    </main>
  )
}
