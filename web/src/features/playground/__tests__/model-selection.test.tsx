import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth-store'

import { DEFAULT_CONFIG } from '../constants'
import { Playground } from '../index'
import { getModelsForMode, getModeModel } from '../lib/model-selection'
import { loadConfig } from '../lib/storage/storage'
import type { ModelOption } from '../types'

const models: ModelOption[] = [
  { label: 'chat', value: 'chat', endpoints: ['openai'] },
  { label: 'image-a', value: 'image-a', endpoints: ['image-generation'] },
  { label: 'image-b', value: 'image-b', endpoints: ['image-generation'] },
  { label: 'video', value: 'video', endpoints: ['openai-video'] },
  { label: 'multi', value: 'multi', endpoints: ['openai', 'image-generation'] },
  { label: 'unknown', value: 'unknown' },
  { label: 'embedding', value: 'embedding', endpoints: ['embeddings'] },
]

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
  useAuthStore.getState().auth.reset()
})

it('filters by endpoint capabilities and includes multi-capability models in each supported workspace', () => {
  expect(getModelsForMode(models, 'chat').map((model) => model.value)).toEqual([
    'chat',
    'multi',
    'unknown',
  ])
  expect(getModelsForMode(models, 'image').map((model) => model.value)).toEqual(
    ['image-a', 'image-b', 'multi']
  )
  expect(getModelsForMode(models, 'video').map((model) => model.value)).toEqual(
    ['video']
  )
})

it('isolates group choices, falls back for removed models and clears unsupported selections', () => {
  const config = {
    ...DEFAULT_CONFIG,
    group: 'default',
    model: 'chat',
    modeModels: { default: { image: 'removed' }, vip: { image: 'image-b' } },
  }
  expect(getModeModel(models, config, 'image')).toBe('image-a')
  expect(getModeModel(models, { ...config, group: 'vip' }, 'image')).toBe(
    'image-b'
  )
  expect(getModeModel(models.slice(0, 1), config, 'video')).toBe('')
  expect(getModeModel([], config, 'chat')).toBe('')
})

it('restores separate choices after switching workspaces and reloading', async () => {
  useAuthStore.getState().auth.setUser({ id: 1, username: 'test', role: 1 })
  vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
    if (url === '/api/user/models') {
      const groupModels =
        (config?.params as { group?: string } | undefined)?.group ===
        'video-group'
          ? getModelsForMode(models, 'video')
          : models.filter((model) => model.value !== 'video')
      return {
        data: {
          success: true,
          data: groupModels.map((model) => model.value),
          supported_endpoint_types: Object.fromEntries(
            groupModels.map((model) => [model.value, model.endpoints ?? []])
          ),
        },
      }
    }
    return {
      data: {
        success: true,
        data: {
          [DEFAULT_CONFIG.group]: { ratio: 1 },
          'video-group': { ratio: 1 },
        },
      },
    }
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const user = userEvent.setup()
  const view = render(
    <QueryClientProvider client={client}>
      <Playground />
    </QueryClientProvider>
  )
  await waitFor(() =>
    expect(screen.getAllByRole('combobox')[0]).toHaveTextContent('chat')
  )
  await user.click(screen.getAllByRole('combobox')[0])
  await user.click(await screen.findByRole('option', { name: 'multi' }))
  await user.click(screen.getByRole('tab', { name: 'Image generation' }))
  await waitFor(() =>
    expect(screen.getAllByRole('combobox')[0]).toHaveTextContent('image-a')
  )
  await user.click(screen.getAllByRole('combobox')[0])
  expect(screen.queryByRole('option', { name: 'chat' })).not.toBeInTheDocument()
  await user.click(await screen.findByRole('option', { name: 'image-b' }))
  await user.click(screen.getByRole('tab', { name: 'Video generation' }))
  expect(screen.getAllByRole('combobox')[0]).toHaveTextContent('video')
  await user.click(screen.getByRole('tab', { name: 'Chat' }))
  expect(screen.getAllByRole('combobox')[0]).toHaveTextContent('multi')
  expect(loadConfig().modeModels?.[DEFAULT_CONFIG.group]).toEqual({
    chat: 'multi',
    image: 'image-b',
  })
  view.unmount()
  render(
    <QueryClientProvider client={client}>
      <Playground />
    </QueryClientProvider>
  )
  await waitFor(() =>
    expect(screen.getAllByRole('combobox')[0]).toHaveTextContent('multi')
  )
  await user.click(screen.getByRole('tab', { name: 'Image generation' }))
  expect(screen.getAllByRole('combobox')[0]).toHaveTextContent('image-b')
  client.clear()
})
