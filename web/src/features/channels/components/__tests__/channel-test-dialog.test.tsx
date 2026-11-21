import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { ChannelTestDialog } from '../dialogs/channel-test-dialog'

vi.mock('../channels-provider', () => ({
  useChannels: () => ({
    currentRow: {
      id: 12,
      type: 61,
      name: 'Video provider',
      models: 'video-model',
      status: 1,
    },
  }),
}))
afterEach(() => vi.restoreAllMocks())

it('checks video model availability without generating a task', async () => {
  const get = vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, time: 1.2 },
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const user = userEvent.setup()
  const view = render(
    <QueryClientProvider client={client}>
      <ChannelTestDialog open onOpenChange={vi.fn()} />
    </QueryClientProvider>
  )
  await user.click(screen.getByRole('combobox', { name: 'Endpoint Type' }))
  await user.click(
    screen.getByRole('option', { name: 'Video Generation (/v1/videos)' })
  )
  expect(screen.getByRole('switch', { name: 'Stream Mode' })).toHaveAttribute(
    'aria-disabled',
    'true'
  )
  expect(screen.getByRole('note')).toHaveTextContent('No video is generated.')
  await user.click(screen.getByRole('button', { name: 'Test Connection' }))
  await waitFor(() => expect(screen.getByText('Success')).toBeVisible())
  expect(screen.queryByText('Task submitted')).toBeNull()
  expect(get).toHaveBeenCalledWith(
    '/api/channel/test/12',
    expect.objectContaining({
      params: expect.objectContaining({
        model: 'video-model',
        endpoint_type: 'openai-video',
      }),
    })
  )
  view.unmount()
  client.clear()
})
