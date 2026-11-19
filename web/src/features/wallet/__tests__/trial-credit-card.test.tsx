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
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { TrialCreditCard } from '../components/trial-credit-card'

afterEach(() => {
  delete window.turnstile
  document.querySelector('#cf-turnstile')?.remove()
})

function showCard() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <TrialCreditCard />
    </QueryClientProvider>
  )
  return client
}

const status = {
  enabled: true,
  turnstile_enabled: true,
  site_key: 'site',
  quota: 100,
  valid_days: 3,
  claim: null,
  subscription: null,
  can_claim: true,
  claimed_days: 0,
  total_days: 1,
  next_quota: 100,
  next_claim_at: 0,
}

it('verifies only on claim, reports failure and allows a fresh successful attempt', async () => {
  let options: Record<string, unknown> = {}
  window.turnstile = {
    render: vi.fn((_element, value) => {
      options = value
      return 'widget'
    }),
    remove: vi.fn(),
  }
  const get = vi
    .spyOn(api, 'get')
    .mockResolvedValue({ data: { success: true, data: status } })
  const post = vi.spyOn(api, 'post').mockImplementation(async () => {
    get.mockResolvedValue({
      data: {
        success: true,
        data: {
          ...status,
          can_claim: false,
          claimed_days: 1,
          next_quota: 0,
          claim: { quota: 100, claimed_at: 1 },
          subscription: {
            amount_total: 100,
            amount_used: 0,
            end_time: 4102444800,
            status: 'active',
          },
        },
      },
    })
    return { data: { success: true } }
  })
  showCard()
  const claim = await screen.findByRole('button', {
    name: 'Claim trial credit',
  })
  expect(claim.closest('[data-slot="card"]')).toHaveClass('col-span-full')
  expect(screen.getByLabelText('Available today')).toBeVisible()
  expect(
    screen.getByRole('progressbar', { name: 'Claim progress' })
  ).toHaveAttribute('aria-valuenow', '0')
  const rules = screen.getByRole('button', { name: 'Rules' })
  expect(rules).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByText(/One schedule per account/)).not.toBeInTheDocument()
  fireEvent.click(rules)
  expect(rules).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByText(/One schedule per account/)).toBeVisible()
  expect(window.turnstile.render).not.toHaveBeenCalled()
  fireEvent.click(claim)
  await waitFor(() => expect(options.action).toBe('trial_credit'))
  act(() => (options['error-callback'] as () => void)())
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Verification is taking too long or failed'
  )
  expect(post).not.toHaveBeenCalled()
  fireEvent.click(claim)
  await waitFor(() => expect(window.turnstile?.render).toHaveBeenCalledTimes(2))
  act(() => {
    ;(options.callback as (token: string) => void)('claim-token')
    ;(options.callback as (token: string) => void)('claim-token')
  })
  await screen.findByText(/Trial credit remaining:/)
  expect(post).toHaveBeenCalledTimes(1)
  expect(post).toHaveBeenCalledWith(
    '/api/user/trial-credit/claim',
    {},
    { headers: { 'X-Turnstile-Token': 'claim-token' } }
  )
  expect(
    screen.queryByRole('button', { name: 'Claim trial credit' })
  ).not.toBeInTheDocument()
})

it('shows progress and blocks the next stage until the server allows it', async () => {
  const get = vi.spyOn(api, 'get').mockResolvedValue({
    data: {
      success: true,
      data: {
        ...status,
        turnstile_enabled: false,
        can_claim: false,
        claimed_days: 1,
        total_days: 3,
        next_quota: 10,
        next_claim_at: 4102444800,
        claim: { quota: 70, claimed_at: 1 },
        subscription: {
          amount_total: 70,
          amount_used: 0,
          end_time: 4102444801,
          status: 'active',
        },
      },
    },
  })
  const client = showCard()
  expect(await screen.findByText('Claimed 1 of 3 days')).toBeVisible()
  expect(
    screen.getByRole('progressbar', { name: 'Claim progress' })
  ).toHaveAttribute('aria-valuenow', '1')
  expect(
    screen.getByRole('progressbar', { name: 'Claim progress' })
  ).toHaveAttribute('aria-valuemax', '3')
  expect(
    screen.getByRole('button', { name: 'Claim trial credit' })
  ).toBeDisabled()
  expect(screen.getByText(/Next claim at/)).toBeVisible()
  get.mockResolvedValue({
    data: {
      success: true,
      data: {
        ...status,
        turnstile_enabled: false,
        can_claim: true,
        claimed_days: 1,
        total_days: 3,
        next_quota: 10,
        next_claim_at: 1,
        claim: { quota: 70, claimed_at: 1 },
        subscription: {
          amount_total: 70,
          amount_used: 0,
          end_time: 4102444801,
          status: 'active',
        },
      },
    },
  })
  await act(() => client.invalidateQueries({ queryKey: ['trial-credit'] }))
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Claim trial credit' })
    ).toBeEnabled()
  )
})

it('claims directly when verification is disabled', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: { ...status, turnstile_enabled: false } },
  })
  const post = vi.spyOn(api, 'post').mockResolvedValue({
    data: { success: false, message: 'Trial credit budget has been reached' },
  })
  showCard()
  fireEvent.click(
    await screen.findByRole('button', { name: 'Claim trial credit' })
  )
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith(
      '/api/user/trial-credit/claim',
      {},
      { headers: { 'X-Turnstile-Token': '' } }
    )
  )
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Claim trial credit' })
    ).toBeEnabled()
  )
  expect(document.querySelector('#cf-turnstile')).toBeNull()
})

it('hides a disabled campaign from accounts without a claim', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: { ...status, enabled: false } },
  })
  const client = showCard()
  await waitFor(() =>
    expect(client.getQueryState(['trial-credit'])?.status).toBe('success')
  )
  expect(
    screen.queryByRole('button', { name: 'Claim trial credit' })
  ).not.toBeInTheDocument()
})

it('does not reserve wallet space while campaign settings are loading', () => {
  vi.spyOn(api, 'get').mockReturnValue(new Promise(() => {}))
  showCard()
  expect(screen.queryByText('Loading trial credit')).not.toBeInTheDocument()
})

it('hides the claim panel when the campaign is disabled even after a claim', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({
    data: {
      success: true,
      data: { ...status, enabled: false, claim: { quota: 100, claimed_at: 1 } },
    },
  })
  const client = showCard()
  await waitFor(() =>
    expect(client.getQueryState(['trial-credit'])?.status).toBe('success')
  )
  expect(screen.queryByText('Trial credit')).not.toBeInTheDocument()
})
