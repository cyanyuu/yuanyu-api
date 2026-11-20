import { api } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'

import type { ModelOption } from '../types'

export type MediaMode = 'image' | 'video'
export type PlaygroundMode = 'chat' | MediaMode
export interface MediaTask {
  id: string
  status: string
  progress?: number
  error?: { message?: string }
}
export interface GeneratedImage {
  src: string
  prompt?: string
}

export function getModelMode(model: ModelOption | undefined): PlaygroundMode {
  if (model?.endpoints?.includes('openai-video')) return 'video'
  if (model?.endpoints?.includes('image-generation')) return 'image'
  return 'chat'
}

export function parseImageResult(result: unknown): GeneratedImage[] {
  if (!result || typeof result !== 'object') {
    throw new Error('No images were returned')
  }
  const data = (result as { data?: unknown }).data
  const entries = Array.isArray(data) ? data : [data]
  const images: GeneratedImage[] = []
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue
    let src = ''
    if (typeof entry.b64_json === 'string' && entry.b64_json) {
      src = `data:image/png;base64,${entry.b64_json}`
    } else if (
      typeof entry.url === 'string' &&
      /^https?:\/\//i.test(entry.url)
    ) {
      const url = new URL(entry.url)
      if (!url.username && !url.password) src = url.href
    }
    if (src) {
      images.push({
        src,
        prompt:
          typeof entry.revised_prompt === 'string'
            ? entry.revised_prompt
            : undefined,
      })
    }
  }
  if (!images.length) throw new Error('No images were returned')
  return images
}

export function buildMediaPayload(
  mode: MediaMode,
  model: string,
  group: string,
  prompt: string,
  options: { size: string; count: number; seconds: string; advanced: string }
): Record<string, unknown> {
  const extra: unknown = JSON.parse(options.advanced || '{}')
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) {
    throw new Error('Additional parameters must be a JSON object')
  }
  const payload: Record<string, unknown> = { ...extra, model, group, prompt }
  if (options.size.trim()) payload.size = options.size.trim()
  if (mode === 'image') {
    if (
      !Number.isInteger(options.count) ||
      options.count < 1 ||
      options.count > 128
    ) {
      throw new Error('Image count must be between 1 and 128')
    }
    payload.n = options.count
    payload.stream = false
  } else if (options.seconds.trim()) {
    const seconds = Number(options.seconds)
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600) {
      throw new Error('Video duration must be between 1 and 3600 seconds')
    }
    payload.seconds = String(seconds)
  }
  return payload
}

export async function submitMedia(
  mode: MediaMode,
  payload: Record<string, unknown>,
  signal: AbortSignal
): Promise<unknown> {
  const response = await api.post(
    mode === 'image' ? '/pg/images/generations' : '/pg/videos',
    payload,
    { signal, timeout: 0, skipErrorHandler: true }
  )
  return requireServerSuccess(response.data)
}

export async function fetchVideoTask(
  id: string,
  signal?: AbortSignal
): Promise<MediaTask> {
  const response = await api.get(`/pg/videos/${encodeURIComponent(id)}`, {
    signal,
    skipErrorHandler: true,
  })
  return parseVideoTask(requireServerSuccess(response.data))
}

export function parseVideoTask(result: unknown): MediaTask {
  if (!result || typeof result !== 'object') {
    throw new Error('Invalid video task response')
  }
  const task = result as Partial<MediaTask>
  if (
    typeof task.id !== 'string' ||
    !task.id.trim() ||
    typeof task.status !== 'string' ||
    !task.status.trim()
  ) {
    throw new Error('Invalid video task response')
  }
  return task as MediaTask
}
