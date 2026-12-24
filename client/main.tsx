import { StrictMode } from 'react'

import '@/app/globals.css'
import { createRoot } from 'react-dom/client'

import { App } from './App'
import { readInitialBootstrap } from './bootstrap'
import { installChunkRecovery } from './chunk-recovery'

installChunkRecovery()

const container = document.getElementById('root')

if (container) {
  createRoot(container).render(
    <StrictMode>
      <App initialBootstrap={readInitialBootstrap()} />
    </StrictMode>
  )
}
