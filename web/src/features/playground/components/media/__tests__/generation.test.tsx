import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { PlaygroundMedia } from '../playground-media'

afterEach(() => vi.restoreAllMocks())

it('keeps video field labels attached to visible controls when the image workspace is hidden', () => {
  const client = new QueryClient()
  const props = {
    model: 'alias',
    group: 'default',
    models: [{ value: 'alias', label: 'alias' }],
    groups: [{ value: 'default', label: 'default', ratio: 1 }],
    loading: false,
    onModelChange: vi.fn(),
    onGroupChange: vi.fn(),
  }
  const view = render(
    <QueryClientProvider client={client}>
      <section hidden>
        <PlaygroundMedia {...props} mode='image' />
      </section>
      <section aria-label='Video workspace'>
        <PlaygroundMedia {...props} mode='video' />
      </section>
    </QueryClientProvider>
  )
  expect(
    within(
      screen.getByRole('region', { name: 'Video workspace' })
    ).getByLabelText('Prompt')
  ).toBeVisible()
  view.unmount()
  client.clear()
})

it('submits the configured image alias and renders the returned image', async () => {
  const post = vi
    .spyOn(api, 'post')
    .mockResolvedValue({ data: { data: [{ b64_json: 'aW1hZ2U=' }] } })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const view = render(
    <QueryClientProvider client={client}>
      <PlaygroundMedia
        mode='image'
        model='my-image-alias'
        group='default'
        models={[{ value: 'my-image-alias', label: 'my-image-alias' }]}
        groups={[{ value: 'default', label: 'default', ratio: 1 }]}
        loading={false}
        onModelChange={vi.fn()}
        onGroupChange={vi.fn()}
      />
    </QueryClientProvider>
  )
  expect(screen.getByRole('button', { name: 'Generate' })).toBeDisabled()
  fireEvent.change(screen.getByLabelText('Prompt'), {
    target: { value: 'A forest' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
  await waitFor(() =>
    expect(screen.getByRole('img', { name: 'Image' })).toHaveAttribute(
      'src',
      'data:image/png;base64,aW1hZ2U='
    )
  )
  expect(post).toHaveBeenCalledWith(
    '/pg/images/generations',
    {
      model: 'my-image-alias',
      group: 'default',
      prompt: 'A forest',
      n: 1,
      stream: false,
    },
    expect.objectContaining({ signal: expect.any(AbortSignal) })
  )
  fireEvent.error(screen.getByRole('img', { name: 'Image' }))
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Media preview failed. Please try again.'
  )
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(screen.getByRole('img', { name: 'Image' })).toHaveAttribute(
    'src',
    'data:image/png;base64,aW1hZ2U='
  )
  view.unmount()
  client.clear()
})

it('polls a queued video and plays its protected artifact when complete', async () => {
  vi.spyOn(api, 'post').mockResolvedValue({
    data: { id: 'video-one', status: 'queued' },
  })
  const contentUrl = `https://gateway.example/v1/tasks/video-one/artifacts/main/content?access=${'a'.repeat(43)}`
  const get = vi.spyOn(api, 'get').mockImplementation(async (url) => {
    if (url === '/pg/videos/video-one') {
      return { data: { id: 'video-one', status: 'completed', progress: 100 } }
    }
    return {
      data: {
        success: true,
        data: {
          artifacts: [{ key: 'main', type: 'video', content_url: contentUrl }],
        },
      },
    }
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const view = render(
    <QueryClientProvider client={client}>
      <PlaygroundMedia
        mode='video'
        model='my-video-alias'
        group='default'
        models={[{ value: 'my-video-alias', label: 'my-video-alias' }]}
        groups={[{ value: 'default', label: 'default', ratio: 1 }]}
        loading={false}
        onModelChange={vi.fn()}
        onGroupChange={vi.fn()}
      />
    </QueryClientProvider>
  )
  expect(screen.queryByLabelText('Image count')).toBeNull()
  expect(screen.getByLabelText('Video duration (seconds)')).toBeEnabled()
  expect(screen.getByLabelText('Prompt')).toHaveClass(
    'field-sizing-fixed',
    'h-64'
  )
  fireEvent.change(screen.getByLabelText('Prompt'), {
    target: { value: 'Moving forest' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Generate' }))
  await waitFor(() =>
    expect(screen.getByLabelText('Generated video')).toHaveAttribute(
      'src',
      contentUrl
    )
  )
  expect(get).toHaveBeenCalledWith('/pg/videos/video-one', expect.anything())
  expect(screen.getByLabelText('Generated video')).toHaveClass(
    'w-auto',
    'max-w-full',
    'object-contain'
  )
  expect(screen.getByRole('status')).toHaveTextContent('Completed')
  expect(screen.getByRole('region', { name: 'Generation result' })).toHaveClass(
    'min-w-0'
  )
  expect(screen.getByRole('button', { name: 'Generate' })).toBeEnabled()
  view.unmount()
  client.clear()
})
