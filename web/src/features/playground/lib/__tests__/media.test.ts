import { describe, expect, it } from 'vitest'

import {
  buildMediaPayload,
  getModelMode,
  parseImageResult,
  parseVideoTask,
} from '../media'

describe('media generation contracts', () => {
  it('selects configured endpoint capabilities without guessing model aliases', () => {
    expect(
      getModelMode({
        label: 'alias',
        value: 'alias',
        endpoints: ['openai-video'],
      })
    ).toBe('video')
    expect(
      getModelMode({
        label: 'alias',
        value: 'alias',
        endpoints: ['image-generation', 'openai'],
      })
    ).toBe('image')
    expect(
      getModelMode({
        label: 'image-named-chat-model',
        value: 'image-named-chat-model',
        endpoints: ['openai'],
      })
    ).toBe('chat')
  })
  it('preserves provider parameters and pins the selected model and group', () => {
    const payload = buildMediaPayload(
      'video',
      'video-alias',
      'default',
      'a tree',
      {
        size: '',
        count: 1,
        seconds: '',
        advanced: '{"model":"other","group":"vip","metadata":{"audio":false}}',
      }
    )
    expect(payload).toEqual({
      model: 'video-alias',
      group: 'default',
      prompt: 'a tree',
      metadata: { audio: false },
    })
    expect(payload).not.toHaveProperty('seconds')
    expect(payload).not.toHaveProperty('size')
  })
  it('rejects invalid quantities before sending billable work', () => {
    const options = { size: '', count: 1, seconds: '', advanced: '{}' }
    expect(() =>
      buildMediaPayload('image', 'model', 'default', 'a tree', {
        ...options,
        count: 129,
      })
    ).toThrow()
    expect(() =>
      buildMediaPayload('video', 'model', 'default', 'a tree', {
        ...options,
        seconds: '-1',
      })
    ).toThrow()
    expect(() =>
      buildMediaPayload('image', 'model', 'default', 'a tree', {
        ...options,
        advanced: '[]',
      })
    ).toThrow()
  })
  it('renders URL and base64 images including object-shaped provider data', () => {
    expect(parseImageResult({ data: { b64_json: 'aW1hZ2U=' } })).toEqual([
      { src: 'data:image/png;base64,aW1hZ2U=' },
    ])
    expect(
      parseImageResult({
        data: [
          { url: 'https://cdn.example/image.png', revised_prompt: 'a tree' },
          { revised_prompt: 'text only' },
        ],
      })
    ).toEqual([{ src: 'https://cdn.example/image.png', prompt: 'a tree' }])
    expect(() =>
      parseImageResult({ data: [{ url: 'javascript:alert(1)' }] })
    ).toThrow()
    expect(() => parseImageResult({ data: [] })).toThrow()
  })
  it('requires a task ID and status before starting video polling', () => {
    expect(parseVideoTask({ id: 'video-task', status: 'queued' })).toEqual({
      id: 'video-task',
      status: 'queued',
    })
    expect(() => parseVideoTask({ task_id: 'video-task' })).toThrow()
    expect(() => parseVideoTask({ id: 42, status: 'queued' })).toThrow()
  })
})
