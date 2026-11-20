import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { GeneratedImageCard } from '../generated-image-card'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps the prompt collapsed and opens the full image in an accessible preview', async () => {
  render(
    <GeneratedImageCard
      image={{
        src: 'data:image/png;base64,aW1hZ2U=',
        prompt: 'A detailed forest prompt',
      }}
      filename='forest'
      onError={vi.fn()}
    />
  )
  const prompt = screen.getByText('A detailed forest prompt')
  expect(prompt).not.toBeVisible()
  fireEvent.click(screen.getByText('Prompt', { selector: 'summary' }))
  expect(prompt).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
  expect(await screen.findByRole('dialog')).toHaveAccessibleName('Preview')
  expect(
    within(screen.getByRole('dialog')).getByRole('img', { name: 'Image' })
  ).toHaveAttribute('src', 'data:image/png;base64,aW1hZ2U=')
})

it('downloads original image bytes with the correct file extension without dashboard credentials', async () => {
  const blob = new Blob(['image bytes'], { type: 'image/webp' })
  const fetchImage = vi
    .fn()
    .mockResolvedValue({ ok: true, blob: async () => blob })
  vi.stubGlobal('fetch', fetchImage)
  const createUrl = vi.fn().mockReturnValue('blob:generated-image')
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = createUrl
      static revokeObjectURL = vi.fn()
    }
  )
  const clicked: { href?: string; download?: string } = {}
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
    function (this: HTMLAnchorElement) {
      clicked.href = this.href
      clicked.download = this.download
    }
  )
  render(
    <GeneratedImageCard
      image={{ src: 'https://cdn.example/forest' }}
      filename='yuanyuapi-image-1'
      onError={vi.fn()}
    />
  )
  fireEvent.click(screen.getByRole('button', { name: 'Download' }))
  await waitFor(() => expect(clicked.download).toBe('yuanyuapi-image-1.webp'))
  expect(clicked.href).toBe('blob:generated-image')
  expect(createUrl).toHaveBeenCalledWith(blob)
  expect(fetchImage).toHaveBeenCalledWith('https://cdn.example/forest', {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  })
})

it('recovers the download action after a network failure and leaves original preview available', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockRejectedValue(new Error('Network unavailable'))
  )
  render(
    <GeneratedImageCard
      image={{ src: 'https://cdn.example/forest' }}
      filename='forest'
      onError={vi.fn()}
    />
  )
  fireEvent.click(screen.getByRole('button', { name: 'Download' }))
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Download' })).toBeEnabled()
  )
  fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
  const dialog = await screen.findByRole('dialog')
  expect(
    within(dialog).getByText('Preview', { selector: 'a' })
  ).toHaveAttribute('href', 'https://cdn.example/forest')
})
