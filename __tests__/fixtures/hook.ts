import type { ComponentType, ReactNode } from 'react'

import { renderHook } from '@testing-library/react'

/** Renders a hook again on every call and returns what it gives then. */
export function hookRenderer<Props, Result>(
  hook: (props: Props) => Result,
  wrapper?: ComponentType<{ children: ReactNode }>
) {
  let view: ReturnType<typeof renderHook<Result, Props>> | undefined
  return {
    render(...args: unknown extends Props ? [] : [Props]) {
      const props = args[0] as Props
      if (view) view.rerender(props)
      else view = renderHook(hook, { initialProps: props, wrapper })
      return view.result.current
    },
    unmount() {
      view?.unmount()
      view = undefined
    },
  }
}
