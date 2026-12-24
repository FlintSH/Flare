import { type ReactNode, createElement } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'

/** Renders with an empty query cache that asks once and shows the failure. */
export const renderWithQueries = (node: ReactNode) =>
  render(
    createElement(
      QueryClientProvider,
      {
        client: new QueryClient({
          defaultOptions: { queries: { retry: false, retryOnMount: false } },
        }),
      },
      node
    )
  )
