import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth-store'

import { PublicTests } from '../components/public-tests'
import type { PricingModel } from '../types'

const models: PricingModel[] = [
  {
    id: 1,
    model_name: 'chat-model',
    enable_groups: ['default'],
    supported_endpoint_types: ['openai'],
    quota_type: 0,
    model_ratio: 1,
    completion_ratio: 1,
  },
  {
    id: 2,
    model_name: 'image-model',
    enable_groups: ['default'],
    supported_endpoint_types: ['image-generation'],
    quota_type: 1,
    model_ratio: 1,
    completion_ratio: 1,
  },
]
const initialAuth = useAuthStore.getState().auth
let client: QueryClient
beforeEach(() => {
  useAuthStore.setState({
    auth: {
      ...initialAuth,
      user: { id: 8291, username: 'viewer', role: 1, group: 'default' },
    },
  })
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
})
afterEach(() => {
  cleanup()
  client.clear()
  useAuthStore.setState({ auth: initialAuth })
  vi.restoreAllMocks()
})

it('requires consent, uses a text model and publishes the returned SVG result', async () => {
  let published = false
  const entry = {
    id: 'public-svg',
    model: 'chat-model',
    status: 'completed',
    duration_ms: 1200,
    created_at: 1,
    can_withdraw: true,
  }
  vi.spyOn(api, 'get').mockImplementation(async () => ({
    data: {
      success: true,
      data: { items: published ? [entry] : [], next_before: 0 },
    },
  }))
  const post = vi.spyOn(api, 'post').mockImplementation(async () => {
    published = true
    return { data: { success: true, data: entry } }
  })
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={client}>
      <PublicTests model={models[0]} />
    </QueryClientProvider>
  )
  await user.click(screen.getByRole('button', { name: 'Pelican test' }))
  const run = screen.getByRole('button', { name: 'Run and publish' })
  expect(run).toBeDisabled()
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  expect(
    screen.queryByRole('combobox', { name: 'Model' })
  ).not.toBeInTheDocument()
  expect(screen.getByText('chat-model', { selector: 'p' })).toBeVisible()
  await user.click(screen.getByRole('checkbox'))
  await user.click(run)
  await waitFor(() =>
    expect(screen.getByRole('status')).toHaveTextContent('SVG published')
  )
  expect(api.get).toHaveBeenCalledWith(
    '/api/public-tests',
    expect.objectContaining({ params: { before: 0, model: 'chat-model' } })
  )
  expect(post).toHaveBeenCalledWith(
    '/pg/public-tests',
    {
      request_id: expect.any(String),
      publish_result: true,
      model: 'chat-model',
      group: 'default',
    },
    expect.objectContaining({ timeout: 0 })
  )
  expect(await screen.findByRole('img', { name: 'Image' })).toHaveAttribute(
    'src',
    '/api/public-tests/public-svg/svg'
  )
  expect(screen.getByRole('button', { name: 'Withdraw result' })).toBeVisible()
})

it('retries an ambiguous request with the same ID instead of starting another charged test', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: { items: [], next_before: 0 } },
  })
  const post = vi
    .spyOn(api, 'post')
    .mockRejectedValueOnce(new Error('Network interrupted'))
    .mockResolvedValueOnce({
      data: { success: true, data: { id: 'receipt', status: 'failed' } },
    })
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={client}>
      <PublicTests model={models[0]} />
    </QueryClientProvider>
  )
  await user.click(screen.getByRole('button', { name: 'Pelican test' }))
  await user.click(screen.getByRole('checkbox'))
  await user.click(screen.getByRole('button', { name: 'Run and publish' }))
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeVisible()
  expect(
    screen.queryByRole('button', { name: 'New test' })
  ).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByRole('button', { name: 'New test' })).toBeVisible()
  expect(post.mock.calls[1][1]).toEqual(post.mock.calls[0][1])
  expect(screen.getByRole('alert')).toHaveTextContent(
    'The model did not return a complete, safe SVG.'
  )
})

it('keeps submission disabled when only image models exist and handles preview errors', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({
    data: {
      success: true,
      data: {
        items: [
          {
            id: 'old-result',
            model: 'chat-model',
            status: 'completed',
            duration_ms: 1000,
            created_at: 1,
          },
        ],
        next_before: 0,
      },
    },
  })
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={client}>
      <PublicTests model={models[1]} />
    </QueryClientProvider>
  )
  await user.click(screen.getByRole('button', { name: 'Pelican test' }))
  expect(screen.getByText('No chat models available')).toBeVisible()
  await user.click(screen.getByRole('checkbox'))
  expect(screen.getByRole('button', { name: 'Run and publish' })).toBeDisabled()
  fireEvent.error(await screen.findByRole('img', { name: 'Image' }))
  expect(screen.getByRole('alert')).toHaveTextContent('Media preview failed.')
})

it('lets an anonymous visitor view public SVG results while requiring login to run a test', async () => {
  useAuthStore.setState({ auth: { ...initialAuth, user: null } })
  vi.spyOn(api, 'get').mockResolvedValue({
    data: {
      success: true,
      data: {
        items: [
          {
            id: 'public-result',
            model: 'chat-model',
            status: 'completed',
            duration_ms: 1000,
            created_at: 1,
          },
        ],
        next_before: 0,
      },
    },
  })
  const root = createRootRoute({
    component: () => <PublicTests model={models[0]} />,
  })
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
  await user.click(await screen.findByRole('button', { name: 'Pelican test' }))
  expect(await screen.findByRole('img', { name: 'Image' })).toHaveAttribute(
    'src',
    '/api/public-tests/public-result/svg'
  )
  expect(screen.getByRole('button', { name: 'Login' })).toHaveAttribute(
    'href',
    expect.stringContaining('/sign-in')
  )
  expect(
    screen.queryByRole('button', { name: 'Run and publish' })
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: 'Withdraw result' })
  ).not.toBeInTheDocument()
})
