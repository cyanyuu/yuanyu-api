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
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'

import { PlaygroundChat } from './components/chat/playground-chat'
import { PlaygroundInput } from './components/input/playground-input'
import { PlaygroundMedia } from './components/media/playground-media'
import {
  useChatHandler,
  usePlaygroundConversation,
  usePlaygroundOptions,
  usePlaygroundState,
} from './hooks'
import type { PlaygroundMode } from './lib/media'
import { getModeModel, getModelsForMode } from './lib/model-selection'

export function Playground() {
  const { t } = useTranslation()
  const [mode, setMode] = useState<PlaygroundMode>('chat')
  const {
    config,
    parameterEnabled,
    messages,
    isLoadingMessages,
    models,
    groups,
    updateMessages,
    setModels,
    setGroups,
    updateConfig,
    updateParameterEnabled,
    clearMessages,
  } = usePlaygroundState()

  const chatModels = getModelsForMode(models, 'chat')
  const chatModel = getModeModel(models, config, 'chat')
  const chatConfig = { ...config, model: chatModel }
  const selectModel = (selectedMode: PlaygroundMode, value: string) => {
    updateConfig('modeModels', {
      ...config.modeModels,
      [config.group]: {
        ...config.modeModels?.[config.group],
        [selectedMode]: value,
      },
    })
  }

  const { sendChat, stopGeneration, isGenerating } = useChatHandler({
    config: chatConfig,
    parameterEnabled,
    onMessageUpdate: updateMessages,
  })

  const {
    editingMessageKey,
    handleSendMessage,
    handleRegenerateMessage,
    handleEditMessage,
    handleEditOpenChange,
    applyEdit,
    handleDeleteMessage,
  } = usePlaygroundConversation({
    messages,
    updateMessages,
    sendChat,
  })

  const handleClearMessages = () => {
    handleEditOpenChange(false)
    clearMessages()
  }

  const { isLoadingModels } = usePlaygroundOptions({
    currentGroup: config.group,
    currentModel: config.model,
    setGroups,
    setModels,
    updateConfig,
  })

  return (
    <div className='relative flex size-full min-h-0 flex-col overflow-hidden'>
      <div className='flex shrink-0 flex-col items-start justify-between gap-2 border-b px-4 py-2 sm:flex-row sm:items-center'>
        <h1 className='text-base font-semibold'>{t('Playground')}</h1>
        <Tabs
          className='max-w-full overflow-x-auto'
          value={mode}
          onValueChange={(value) => setMode(value as PlaygroundMode)}
        >
          <TabsList variant='line' aria-label={t('Generation mode')}>
            <TabsTrigger value='chat'>{t('Chat')}</TabsTrigger>
            <TabsTrigger value='image'>{t('Image generation')}</TabsTrigger>
            <TabsTrigger value='video'>{t('Video generation')}</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      {(['image', 'video'] as const).map((mediaMode) => (
        <div
          key={mediaMode}
          hidden={mode !== mediaMode}
          className={
            mode === mediaMode ? 'flex min-h-0 flex-1 flex-col' : 'hidden'
          }
        >
          <PlaygroundMedia
            mode={mediaMode}
            model={getModeModel(models, config, mediaMode)}
            group={config.group}
            models={getModelsForMode(models, mediaMode)}
            groups={groups}
            loading={isLoadingModels}
            onModelChange={(value) => selectModel(mediaMode, value)}
            onGroupChange={(value) => updateConfig('group', value)}
          />
        </div>
      ))}
      <div
        hidden={mode !== 'chat'}
        className={mode === 'chat' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}
      >
        {/* Full-width scroll container: scrolling works even over side whitespace */}
        <div className='flex min-h-0 flex-1 flex-col overflow-hidden'>
          <PlaygroundChat
            messages={messages}
            isLoadingMessages={isLoadingMessages}
            onRegenerateMessage={handleRegenerateMessage}
            onEditMessage={handleEditMessage}
            onDeleteMessage={handleDeleteMessage}
            onSelectPrompt={handleSendMessage}
            isGenerating={isGenerating}
            editingKey={editingMessageKey}
            onCancelEdit={handleEditOpenChange}
            onSaveEdit={(newContent) => applyEdit(newContent, false)}
            onSaveEditAndSubmit={(newContent) => applyEdit(newContent, true)}
          />
        </div>

        {/* Input area: center content and constrain to the same container width */}
        <div className='mx-auto w-full max-w-4xl'>
          <PlaygroundInput
            config={chatConfig}
            disabled={isGenerating}
            groups={groups}
            groupValue={config.group}
            isGenerating={isGenerating}
            isModelLoading={isLoadingModels}
            modelValue={chatModel}
            models={chatModels}
            onGroupChange={(value) => updateConfig('group', value)}
            onConfigChange={updateConfig}
            onClearMessages={handleClearMessages}
            onModelChange={(value) => selectModel('chat', value)}
            onParameterEnabledChange={updateParameterEnabled}
            onStop={stopGeneration}
            onSubmit={handleSendMessage}
            parameterEnabled={parameterEnabled}
            hasMessages={messages.length > 0}
          />
        </div>
      </div>
    </div>
  )
}
