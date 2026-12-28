import { StrictMode, startTransition } from 'react'

import '@/app/globals.css'
import { createRoot } from 'react-dom/client'

import { keepFirstAnswers } from '@/lib/client/first-answers'

import { App } from './App'
import { readInitialBootstrap } from './bootstrap'
import { preloadRouteChunk } from './pages/routes'

const initialBootstrap = readInitialBootstrap()
keepFirstAnswers(initialBootstrap)

// Once React has drawn a skeleton it keeps it for 300 ms. The page's code is
// usually about to arrive, so it gets a moment, and a transition draws loaded
// code without a skeleton in between.
void Promise.race([
  preloadRouteChunk(window.location.pathname, 'visit'),
  new Promise((resolve) => setTimeout(resolve, 100)),
]).then(() =>
  startTransition(() =>
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <App initialBootstrap={initialBootstrap} />
      </StrictMode>
    )
  )
)
