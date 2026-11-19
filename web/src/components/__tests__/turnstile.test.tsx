/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { act, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { Turnstile } from '../turnstile'

afterEach(() => {
  delete window.turnstile
  document.querySelector('#cf-turnstile')?.remove()
  vi.useRealTimers()
})

it('keeps callbacks current and ignores removed widgets', () => {
  let options: Record<string, unknown> = {}
  const remove = vi.fn()
  const renderWidget = vi.fn(
    (_element: HTMLElement, value: Record<string, unknown>) => {
      options = value
      return 'widget'
    }
  )
  window.turnstile = { render: renderWidget, remove }
  const first = vi.fn()
  const next = vi.fn()
  const view = render(
    <Turnstile siteKey='site' action='trial_credit' onVerify={first} />
  )
  view.rerender(
    <Turnstile siteKey='site' action='trial_credit' onVerify={next} />
  )
  act(() => (options.callback as (token: string) => void)('verified-token'))
  expect(next).toHaveBeenCalledWith('verified-token')
  expect(first).not.toHaveBeenCalled()
  expect(renderWidget).toHaveBeenCalledTimes(1)
  view.unmount()
  expect(remove).toHaveBeenCalledWith('widget')
  act(() => (options.callback as (token: string) => void)('stale-token'))
  expect(next).toHaveBeenCalledTimes(1)
})

it('shares the script between waiting widgets and reports download failure with retry', () => {
  const fail = vi.fn()
  const view = render(
    <>
      <Turnstile siteKey='site' onVerify={vi.fn()} onError={fail} />
      <Turnstile siteKey='site' onVerify={vi.fn()} />
    </>
  )
  const script = document.querySelector('#cf-turnstile')
  if (!script) throw new Error('Challenge script was not loaded')
  expect(document.querySelectorAll('#cf-turnstile')).toHaveLength(1)
  fireEvent.error(script)
  expect(fail).toHaveBeenCalledTimes(1)
  expect(document.querySelector('#cf-turnstile')).toBeNull()
  view.unmount()
  render(<Turnstile siteKey='site' onVerify={vi.fn()} />)
  expect(document.querySelector('#cf-turnstile')).not.toBeNull()
})

it('ends an unavailable challenge instead of waiting indefinitely', () => {
  vi.useFakeTimers()
  const fail = vi.fn()
  const view = render(
    <Turnstile siteKey='site' onVerify={vi.fn()} onError={fail} />
  )
  act(() => vi.advanceTimersByTime(12000))
  expect(fail).toHaveBeenCalledTimes(1)
  view.unmount()
  act(() => vi.runOnlyPendingTimers())
  expect(fail).toHaveBeenCalledTimes(1)
})
