import { StrictMode } from 'react'

import '@/app/globals.css'
import { createRoot } from 'react-dom/client'

import { App } from './App'
import { readInitialBootstrap } from './bootstrap'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App initialBootstrap={readInitialBootstrap()} />
  </StrictMode>
)
