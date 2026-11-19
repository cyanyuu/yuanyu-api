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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { SettingsPageProvider } from '../../components/settings-page-context'
import { TrialCreditSettingsSection } from '../trial-credit-settings-section'

function Fixture() {
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  return (
    <>
      <div ref={setContainer} />
      <SettingsPageProvider actionsContainer={container}>
        <TrialCreditSettingsSection />
      </SettingsPageProvider>
    </>
  )
}

async function showSettings() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const router = createRouter({
    routeTree: createRootRoute({ component: Fixture }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
  await screen.findByRole('switch', { name: 'Enable trial credit claims' })
}

it('saves quota and independent verification together as one policy', async () => {
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  await showSettings()
  expect(
    screen.getByRole('switch', {
      name: 'Verify with Turnstile when claiming trial credit',
    })
  ).toBeChecked()
  fireEvent.click(
    screen.getByRole('switch', { name: 'Enable trial credit claims' })
  )
  fireEvent.click(
    screen.getByRole('switch', {
      name: 'Verify with Turnstile when claiming trial credit',
    })
  )
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Day 1 quota' }), {
    target: { value: '500000' },
  })
  fireEvent.change(
    screen.getByRole('spinbutton', {
      name: 'Validity after the final scheduled day (days)',
    }),
    { target: { value: '7' } }
  )
  fireEvent.change(
    screen.getByRole('spinbutton', { name: 'Daily trial credit budget' }),
    { target: { value: '5000000' } }
  )
  fireEvent.change(
    screen.getByRole('spinbutton', { name: 'Total trial credit budget' }),
    { target: { value: '50000000' } }
  )
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith('/api/option/', {
      key: 'TrialCreditSetting',
      value: JSON.stringify({
        enabled: true,
        turnstile_enabled: false,
        quota: 500000,
        daily_quotas: [500000],
        valid_days: 7,
        daily_budget: 5000000,
        total_budget: 50000000,
      }),
    })
  )
})

it('configures the number of days and saves a separate quota for each day', async () => {
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  await showSettings()
  fireEvent.change(
    screen.getByRole('spinbutton', { name: 'Trial credit days' }),
    { target: { value: '3' } }
  )
  for (const [index, quota] of [70000, 10000, 20000].entries()) {
    fireEvent.change(
      screen.getByRole('spinbutton', { name: `Day ${index + 1} quota` }),
      { target: { value: String(quota) } }
    )
  }
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
  await waitFor(() => expect(put).toHaveBeenCalled())
  const request = put.mock.calls[0][1] as { value: string }
  const saved = JSON.parse(request.value)
  expect(saved.daily_quotas).toEqual([70000, 10000, 20000])
  expect(saved.quota).toBe(70000)
})

it('blocks enabling claims with an insufficient campaign budget', async () => {
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  await showSettings()
  fireEvent.click(
    screen.getByRole('switch', { name: 'Enable trial credit claims' })
  )
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
  expect(
    await screen.findByText(
      'Trial credit budgets must cover at least one claim'
    )
  ).toBeVisible()
  expect(put).not.toHaveBeenCalled()
})
