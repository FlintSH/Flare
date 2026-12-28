import { Suspense } from 'react'

import type { DashboardShellData } from '@/client/bootstrap'

import { GlobalDropZone } from '@/components/dashboard/global-drop-zone'
import { DashboardNav } from '@/components/dashboard/nav'
import { UserNav } from '@/components/dashboard/user-nav'
import { FileSheetHost } from '@/components/file/sheet/file-sheet-host'
import { FindHost } from '@/components/find/find-host'
import { PasteAnywhere } from '@/components/intake/paste-anywhere'
import { DynamicBackground } from '@/components/layout/dynamic-background'
import { Footer } from '@/components/layout/footer'
import { PermissionGate } from '@/components/roles/permission-gate'
import { UploadDock } from '@/components/upload/upload-dock'
import { UploadTraySync } from '@/components/upload/upload-tray-sync'

export function DashboardWrapper({
  children,
  showFooter,
  maxUploadSize,
  saved,
  features,
}: DashboardShellData & { children: React.ReactNode }) {
  return (
    <FindHost features={features}>
      {/* The footer comes with the page: under its placeholder it would be in
          view, then jump off screen. */}
      <div className="relative flex flex-col flex-1 min-h-screen pb-[var(--upload-dock-offset,0px)] [&:has([data-page-loading])>footer]:hidden">
        <DynamicBackground />
        <PermissionGate permission="files.upload">
          <GlobalDropZone maxSize={maxUploadSize} saved={saved} />
          <UploadTraySync />
          <div className="contents" data-upload-dock>
            <UploadDock />
          </div>
        </PermissionGate>
        <PasteAnywhere maxSize={maxUploadSize} saved={saved} />
        <Suspense>
          <FileSheetHost />
        </Suspense>

        <a
          href="#main-content"
          className="fixed left-6 top-6 z-[100] -translate-y-[200%] rounded-lg bg-primary px-4 py-3 text-primary-foreground focus:translate-y-0"
        >
          Skip to content
        </a>
        {/* The bar shares the content column's width and gutters. */}
        <header className="fixed inset-x-0 top-0 z-40 pt-4">
          {/* Fades scrolled content out above and behind the floating bar. */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-gradient-to-b from-background via-background/70 to-transparent"
          />
          <div className="relative mx-auto max-w-7xl px-4">
            <div className="flex h-16 items-center gap-3 rounded-2xl border border-border/60 bg-background/85 px-4 shadow-sm backdrop-blur-xl sm:px-6">
              <DashboardNav />
              <div className="ml-auto flex shrink-0 items-center">
                <UserNav />
              </div>
            </div>
          </div>
        </header>
        {/* The footer waits for a list that is still loading: the list would
            push it off screen. */}
        <main
          id="main-content"
          tabIndex={-1}
          className="relative z-10 w-full min-w-0 flex-1 pt-24 outline-none [&:has([data-page-loading])+footer]:hidden"
        >
          <div className="mx-auto max-w-7xl px-4 py-6">{children}</div>
        </main>
        {showFooter && <Footer compact />}
      </div>
    </FindHost>
  )
}
