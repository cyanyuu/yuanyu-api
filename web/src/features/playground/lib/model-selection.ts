import type { ModelOption, PlaygroundConfig } from '../types'
import type { PlaygroundMode } from './media'

export function getModelsForMode(
  models: ModelOption[],
  mode: PlaygroundMode
): ModelOption[] {
  return models.filter((model) => {
    const endpoints = model.endpoints ?? []
    if (mode === 'image') return endpoints.includes('image-generation')
    if (mode === 'video') return endpoints.includes('openai-video')
    return (
      endpoints.length === 0 ||
      endpoints.some((endpoint) =>
        ['openai', 'openai-response', 'anthropic', 'gemini'].includes(endpoint)
      )
    )
  })
}

export function getModeModel(
  models: ModelOption[],
  config: PlaygroundConfig,
  mode: PlaygroundMode
): string {
  const available = getModelsForMode(models, mode)
  const saved = config.modeModels?.[config.group]?.[mode]
  if (saved && available.some((model) => model.value === saved)) return saved
  if (available.some((model) => model.value === config.model)) {
    return config.model
  }
  return available[0]?.value ?? ''
}
