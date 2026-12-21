import { StrictMode } from 'react'

import '@/app/globals.css'
import { createRoot } from 'react-dom/client'

import { App } from './App'
import { captureEarlyLoginState, readInitialBootstrap } from './bootstrap'
import { installChunkRecovery } from './chunk-recovery'
import { preloadRouteChunk } from './pages/routes'

installChunkRecovery()

const container =
  document.getElementById('root') ?? document.getElementById('__flare_root__')

if (container) {
  const initialBootstrap = readInitialBootstrap()
  const mount = () => {
    if (container.dataset.ssrLogin === '1') {
      captureEarlyLoginState(container)
      delete container.dataset.ssrLogin
    }
    createRoot(container).render(
      <StrictMode>
        <App initialBootstrap={initialBootstrap} />
      </StrictMode>
    )
  }

  if (container.dataset.ssrLogin === '1') {
    void preloadRouteChunk('/auth/login').then(mount)
  } else {
    mount()
  }
}
