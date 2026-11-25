import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth-store'

import { PublicTestNotifications } from '../components/public-test-notifications'
import { PublicTests } from '../components/public-tests'
import type { PricingModel } from '../types'

const models: PricingModel[] = [
  {
    id: 1,
    model_name: 'chat-model',
    enable_groups: ['default', 'GPT'],
    supported_endpoint_types: ['openai'],
    quota_type: 0,
    model_ratio: 1,
    completion_ratio: 1,
  },
  {
    id: 2,
    model_name: 'image-model',
    enable_groups: ['default', 'GPT'],
    supported_endpoint_types: ['image-generation'],
    quota_type: 1,
    model_ratio: 1,
    completion_ratio: 1,
  },
]
const initialAuth = useAuthStore.getState().auth
let client: QueryClient
beforeEach(() => {
  localStorage.removeItem('yuanyuapi:pelican-notifications:v1:8291')
  localStorage.removeItem('yuanyuapi:pelican-notifications:v1:8292')
  useAuthStore.setState({
    auth: {
      ...initialAuth,
      user: { id: 8291, username: 'viewer', role: 1, group: 'default' },
    },
  })
  vi.spyOn(api, 'get').mockResolvedValue({ data: { success: true, data: [] } })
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
    request_effort: 'high',
  }
  vi.spyOn(api, 'get').mockImplementation(async (url) =>
    url === '/api/public-tests/mine'
      ? { data: { success: true, data: [] } }
      : {
          data: {
            success: true,
            data: { items: published ? [entry] : [], next_before: 0 },
          },
        }
  )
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
      group: 'GPT',
    },
    expect.objectContaining({ skipErrorHandler: true })
  )
  expect(await screen.findByRole('img', { name: 'Image' })).toHaveAttribute(
    'src',
    '/api/public-tests/public-svg/svg'
  )
  expect(
    screen.getByRole('button', { name: 'Delete test result' })
  ).toBeVisible()
  expect(screen.getByText('Request reasoning effort: high')).toBeVisible()
})

it('retries an ambiguous request with the same ID instead of starting another charged test', async () => {
  vi.spyOn(api, 'get').mockImplementation(async (url) => ({
    data: {
      success: true,
      data:
        url === '/api/public-tests/mine' ? [] : { items: [], next_before: 0 },
    },
  }))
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
  vi.spyOn(api, 'get').mockImplementation(async (url) =>
    url === '/api/public-tests/mine'
      ? { data: { success: true, data: [] } }
      : {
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
        }
  )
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
    screen.queryByRole('button', { name: 'Delete test result' })
  ).not.toBeInTheDocument()
})

it('lets the owner confirm deletion and removes the result from the gallery', async () => {
  let deleted = false
  const entry = {
    id: 'own-test',
    model: 'chat-model',
    status: 'completed',
    duration_ms: 1000,
    created_at: 1,
    can_withdraw: true,
  }
  vi.spyOn(api, 'get').mockImplementation(async (url) =>
    url === '/api/public-tests/mine'
      ? { data: { success: true, data: [] } }
      : {
          data: {
            success: true,
            data: { items: deleted ? [] : [entry], next_before: 0 },
          },
        }
  )
  const remove = vi.spyOn(api, 'delete').mockImplementation(async () => {
    deleted = true
    return { data: { success: true, data: null } }
  })
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={client}>
      <PublicTests model={models[0]} />
    </QueryClientProvider>
  )
  await user.click(screen.getByRole('button', { name: 'Pelican test' }))
  await user.click(
    await screen.findByRole('button', { name: 'Delete test result' })
  )
  expect(remove).not.toHaveBeenCalled()
  const dialog = screen.getByRole('alertdialog', { name: 'Delete test result' })
  await user.click(
    within(dialog).getByRole('button', { name: 'Delete test result' })
  )
  await waitFor(() =>
    expect(screen.queryByRole('img', { name: 'Image' })).not.toBeInTheDocument()
  )
  expect(remove).toHaveBeenCalledWith('/api/public-tests/own-test')
  expect(screen.getByText('No public tests yet')).toBeVisible()
})

it('shows output truncation separately from unsafe SVG rejection', async () => {
  vi.spyOn(api, 'get').mockImplementation(async (url) => ({
    data: {
      success: true,
      data:
        url === '/api/public-tests/mine' ? [] : { items: [], next_before: 0 },
    },
  }))
  vi.spyOn(api, 'post').mockResolvedValue({
    data: {
      success: true,
      data: { id: 'truncated', status: 'truncated', request_effort: 'max' },
    },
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
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The upstream stopped at its output limit'
  )
  expect(screen.getByRole('button', { name: 'New test' })).toBeVisible()
})

it('keeps polling and notifies the owner after the test dialog closes', async () => {
  const queued = {
    id: 'background-one',
    model: 'chat-model',
    status: 'queued',
    created_at: 1,
    duration_ms: 0,
    background_task: true,
  }
  let tasks: (typeof queued)[] = []
  vi.spyOn(api, 'get').mockImplementation(async (url) => ({
    data: {
      success: true,
      data:
        url === '/api/public-tests/mine'
          ? tasks
          : { items: [], next_before: 0 },
    },
  }))
  vi.spyOn(api, 'post').mockImplementation(async () => {
    tasks = [queued]
    return { data: { success: true, data: queued } }
  })
  const success = vi.spyOn(toast, 'success')
  const error = vi.spyOn(toast, 'error')
  const user = userEvent.setup()
  const view = render(
    <QueryClientProvider client={client}>
      <PublicTestNotifications />
      <PublicTests model={models[0]} />
    </QueryClientProvider>
  )
  await user.click(screen.getByRole('button', { name: 'Pelican test' }))
  await user.click(screen.getByRole('checkbox'))
  await user.click(screen.getByRole('button', { name: 'Run and publish' }))
  expect(
    await screen.findByText(
      'Task submitted. You can close this dialog; you will be notified when it finishes.'
    )
  ).toBeVisible()
  expect(
    screen.queryByRole('button', { name: 'New test' })
  ).not.toBeInTheDocument()
  expect(
    screen.getByRole('tab', { name: 'Public test results' })
  ).toHaveAttribute('aria-selected', 'true')
  expect(screen.queryByRole('tabpanel', { name: 'My test tasks' })).toBeNull()
  await user.click(screen.getByRole('tab', { name: 'My test tasks' }))
  const taskPanel = screen.getByRole('tabpanel', { name: 'My test tasks' })
  expect(await within(taskPanel).findByText('chat-model')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Close' }))
  tasks = [{ ...queued, status: 'completed' }]
  await act(async () => {
    await client.invalidateQueries({ queryKey: ['public-test-tasks'] })
  })
  await waitFor(() =>
    expect(success).toHaveBeenCalledWith(
      'Pelican test completed: chat-model',
      expect.any(Object)
    )
  )
  expect(error).not.toHaveBeenCalled()
  await act(async () => {
    await client.invalidateQueries({ queryKey: ['public-test-tasks'] })
  })
  expect(success).toHaveBeenCalledTimes(1)
  view.unmount()
  render(
    <QueryClientProvider client={client}>
      <PublicTestNotifications />
    </QueryClientProvider>
  )
  await act(async () => {
    await client.invalidateQueries({ queryKey: ['public-test-tasks'] })
  })
  expect(success).toHaveBeenCalledTimes(1)
  useAuthStore.setState({
    auth: {
      ...initialAuth,
      user: { id: 8292, username: 'another-user', role: 1 },
    },
  })
  tasks = []
  await act(async () => {
    await client.invalidateQueries({ queryKey: ['public-test-tasks'] })
  })
  expect(success).toHaveBeenCalledTimes(1)
})

it('delivers a failed task once and ignores another user’s cached tasks', async () => {
  const failure = {
    id: 'failed-background',
    model: 'chat-model',
    status: 'interrupted',
    created_at: 1,
    duration_ms: 0,
    background_task: true,
  }
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: [failure] },
  })
  const error = vi.spyOn(toast, 'error')
  const success = vi.spyOn(toast, 'success')
  render(
    <QueryClientProvider client={client}>
      <PublicTestNotifications />
    </QueryClientProvider>
  )
  await waitFor(() =>
    expect(error).toHaveBeenCalledWith(
      'Pelican test failed: chat-model',
      expect.any(Object)
    )
  )
  await act(async () => {
    await client.invalidateQueries({ queryKey: ['public-test-tasks'] })
  })
  expect(error).toHaveBeenCalledTimes(1)
  vi.mocked(api.get).mockResolvedValue({ data: { success: true, data: [] } })
  await act(async () => {
    useAuthStore.setState({
      auth: { ...initialAuth, user: { id: 8292, username: 'other', role: 1 } },
    })
  })
  await act(async () => {
    client.setQueryData(
      ['public-test-tasks', 8291],
      [{ ...failure, id: 'other-result', status: 'completed' }]
    )
    await client.invalidateQueries({ queryKey: ['public-test-tasks', 8292] })
  })
  expect(error).toHaveBeenCalledTimes(1)
  expect(success).not.toHaveBeenCalled()
})
