import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, ImageIcon, VideoIcon } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { EmptyState } from '@/components/empty-state'
import { LoadingState } from '@/components/loading-state'
import { MediaPreview } from '@/components/media-preview'
import { ModelGroupSelector } from '@/components/model-group-selector'
import { StatusBadge, type StatusVariant } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { getTaskArtifacts } from '@/features/usage-logs/api'
import { formatNumber } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'

import {
  buildMediaPayload,
  fetchVideoTask,
  parseImageResult,
  parseVideoTask,
  submitMedia,
  type GeneratedImage,
  type MediaMode,
  type MediaTask,
} from '../../lib/media'
import type { GroupOption, ModelOption } from '../../types'
import { GeneratedImageCard } from './generated-image-card'

interface PlaygroundMediaProps {
  mode: MediaMode
  model: string
  group: string
  models: ModelOption[]
  groups: GroupOption[]
  loading: boolean
  onModelChange: (value: string) => void
  onGroupChange: (value: string) => void
}

export function PlaygroundMedia(props: PlaygroundMediaProps) {
  const { t } = useTranslation()
  const inputId = useId()
  const [prompt, setPrompt] = useState('')
  const [size, setSize] = useState('')
  const [count, setCount] = useState(1)
  const [seconds, setSeconds] = useState('')
  const [advanced, setAdvanced] = useState('{}')
  const [images, setImages] = useState<GeneratedImage[]>([])
  const [task, setTask] = useState<MediaTask | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [previewFailed, setPreviewFailed] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const taskQuery = useQuery({
    queryKey: ['playground-video', task?.id],
    queryFn: ({ signal }) => fetchVideoTask(task?.id || '', signal),
    enabled: Boolean(task),
    refetchInterval: (query) => {
      if (query.state.error) return false
      const status = query.state.data?.status
      return status &&
        ['completed', 'failed', 'cancelled', 'canceled'].includes(status)
        ? false
        : 3000
    },
    retry: false,
    meta: { errorToast: false },
  })
  const currentTask = taskQuery.data || task
  const activeTask =
    currentTask &&
    !['completed', 'failed', 'cancelled', 'canceled'].includes(
      currentTask.status
    )
  const artifacts = useQuery({
    queryKey: ['playground-video-artifacts', currentTask?.id],
    queryFn: () => getTaskArtifacts(currentTask?.id || ''),
    enabled: currentTask?.status === 'completed',
    retry: false,
    meta: { errorToast: false },
  })
  const videoUrl =
    artifacts.data?.artifacts.find((artifact) => artifact.type === 'video')
      ?.content_url || artifacts.data?.legacyContentUrl

  useEffect(() => () => controller.current?.abort(), [])

  const generate = async () => {
    if (busy || activeTask || !prompt.trim() || !props.model || !props.group) {
      return
    }
    const request = new AbortController()
    controller.current = request
    setError('')
    setPreviewFailed(false)
    try {
      const payload = buildMediaPayload(
        props.mode,
        props.model,
        props.group,
        prompt.trim(),
        { size, count, seconds, advanced }
      )
      setBusy(true)
      const result = await submitMedia(props.mode, payload, request.signal)
      if (request.signal.aborted) return
      if (props.mode === 'image') {
        setImages(
          parseImageResult(result).map((image) => ({
            ...image,
            prompt: image.prompt || prompt.trim(),
          }))
        )
      } else setTask(parseVideoTask(result))
    } catch (cause) {
      if (!request.signal.aborted) {
        const message =
          cause instanceof Error ? cause.message : 'Request error occurred'
        setError(message)
        handleServerError(cause)
      }
    } finally {
      if (controller.current === request) {
        controller.current = null
        setBusy(false)
      }
    }
  }

  const waiting =
    busy ||
    Boolean(
      activeTask &&
      currentTask?.status !== 'completed' &&
      currentTask?.status !== 'failed'
    )
  const statusLabels: Record<string, string> = {
    queued: t('Queued'),
    in_progress: t('In Progress'),
    completed: t('Completed'),
    failed: t('Failed'),
    cancelled: t('Cancelled'),
    canceled: t('Cancelled'),
  }
  const statusVariants: Record<string, StatusVariant> = {
    queued: 'neutral',
    in_progress: 'info',
    completed: 'success',
    failed: 'danger',
    cancelled: 'neutral',
    canceled: 'neutral',
  }
  return (
    <div className='bg-muted/25 grid min-h-0 flex-1 content-start items-start gap-5 overflow-y-auto p-4 font-sans lg:grid-cols-[minmax(320px,380px)_minmax(0,1fr)] lg:p-6'>
      <form
        className='bg-background flex min-w-0 flex-col gap-5 rounded-xl p-5'
        onSubmit={(event) => {
          event.preventDefault()
          void generate()
        }}
      >
        <h2 className='text-base font-semibold tracking-tight'>
          {props.mode === 'image'
            ? t('Image generation')
            : t('Video generation')}
        </h2>
        <ModelGroupSelector
          className='h-10 w-full max-w-none [&>span:first-of-type]:flex-1 [&>span:first-of-type]:text-left'
          selectedModel={props.model}
          models={props.models}
          onModelChange={props.onModelChange}
          selectedGroup={props.group}
          groups={props.groups}
          onGroupChange={props.onGroupChange}
          disabled={waiting || props.loading}
        />
        <div className='grid gap-2'>
          <Label htmlFor={`${inputId}-prompt`}>{t('Prompt')}</Label>
          <Textarea
            className='bg-background field-sizing-fixed h-64 max-h-96 min-h-40 resize-y px-3 py-3 leading-relaxed'
            id={`${inputId}-prompt`}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            disabled={waiting}
            rows={5}
            required
          />
        </div>
        <div className='grid grid-cols-2 items-start gap-4'>
          <div className='grid gap-2'>
            <Label htmlFor={`${inputId}-size`}>{t('Size')}</Label>
            <Input
              className='h-10'
              id={`${inputId}-size`}
              value={size}
              onChange={(event) => setSize(event.target.value)}
              disabled={waiting}
              placeholder={t('Use model default')}
            />
          </div>
          {props.mode === 'image' ? (
            <div className='grid gap-2'>
              <Label htmlFor={`${inputId}-count`}>{t('Image count')}</Label>
              <Input
                className='h-10'
                id={`${inputId}-count`}
                type='number'
                min={1}
                max={128}
                step={1}
                value={count}
                onChange={(event) => setCount(event.target.valueAsNumber)}
                disabled={waiting}
              />
            </div>
          ) : (
            <div className='grid gap-2'>
              <Label htmlFor={`${inputId}-seconds`}>
                {t('Video duration (seconds)')}
              </Label>
              <Input
                className='h-10'
                id={`${inputId}-seconds`}
                type='number'
                min={1}
                max={3600}
                step={1}
                value={seconds}
                onChange={(event) => setSeconds(event.target.value)}
                disabled={waiting}
                placeholder={t('Use model default')}
              />
            </div>
          )}
        </div>
        <details className='group bg-muted/50 rounded-lg px-3 py-3'>
          <summary className='text-muted-foreground hover:text-foreground cursor-pointer text-sm transition-colors'>
            {t('Additional parameters (JSON)')}
          </summary>
          <Label htmlFor={`${inputId}-advanced`} className='sr-only'>
            {t('Additional parameters (JSON)')}
          </Label>
          <Textarea
            id={`${inputId}-advanced`}
            className='mt-2 font-mono text-xs'
            value={advanced}
            onChange={(event) => setAdvanced(event.target.value)}
            disabled={waiting}
            rows={6}
          />
        </details>
        <Button
          className='h-11 w-full gap-2'
          type='submit'
          disabled={
            waiting ||
            props.loading ||
            !props.model ||
            !props.group ||
            !prompt.trim()
          }
        >
          {t('Generate')}
          <ArrowUpRight className='size-4' aria-hidden='true' />
        </Button>
        {error && (
          <p role='alert' className='text-destructive text-sm'>
            {t(error)}
          </p>
        )}
      </form>
      <section
        aria-label={t('Generation result')}
        className='bg-background min-w-0 rounded-xl p-4 sm:p-5'
      >
        <h2 className='mb-5 text-base font-semibold tracking-tight'>
          {t('Generation result')}
        </h2>
        {busy && <LoadingState message={t('Generating...')} />}
        {!busy && !images.length && !currentTask && (
          <EmptyState
            icon={props.mode === 'image' ? ImageIcon : VideoIcon}
            title={t('Generation result')}
            description={t(
              'Choose a configured model and enter a prompt to generate media.'
            )}
          />
        )}
        {previewFailed && (
          <div role='alert'>
            <p className='text-sm'>
              {t('Media preview failed. Please try again.')}
            </p>
            <Button variant='outline' onClick={() => setPreviewFailed(false)}>
              {t('Retry')}
            </Button>
          </div>
        )}
        {!previewFailed && images.length > 0 && (
          <div
            className={
              images.length === 1
                ? 'mx-auto w-full max-w-3xl'
                : 'grid items-start gap-4 xl:grid-cols-2'
            }
          >
            {images.map((image, index) => (
              <GeneratedImageCard
                key={image.src}
                image={image}
                filename={`yuanyuapi-image-${index + 1}`}
                onError={() => setPreviewFailed(true)}
              />
            ))}
          </div>
        )}
        {currentTask && (
          <div className='grid min-w-0 gap-4'>
            <div className='bg-muted/50 flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg px-3 py-2'>
              <div className='flex min-w-0 flex-1 items-center gap-1'>
                <span
                  className='text-muted-foreground truncate text-xs'
                  title={currentTask.id}
                >
                  {currentTask.id}
                </span>
                <CopyButton value={currentTask.id} />
              </div>
              <div
                role='status'
                className='text-muted-foreground flex shrink-0 items-center gap-2 text-xs tabular-nums'
              >
                <StatusBadge
                  label={statusLabels[currentTask.status] || t('Unknown')}
                  variant={statusVariants[currentTask.status] || 'neutral'}
                  type='text'
                  copyable={false}
                />
                {typeof currentTask.progress === 'number' &&
                  `${formatNumber(currentTask.progress)}%`}
              </div>
            </div>
            {currentTask.status === 'failed' && (
              <p role='alert' className='text-destructive text-sm'>
                {currentTask.error?.message || t('Video generation failed')}
              </p>
            )}
            {taskQuery.isError && (
              <div role='alert'>
                <p className='text-sm'>{t('Failed to refresh video status')}</p>
                <Button
                  variant='outline'
                  onClick={() => void taskQuery.refetch()}
                >
                  {t('Retry')}
                </Button>
              </div>
            )}
            {artifacts.isError && (
              <div role='alert'>
                <p className='text-sm'>{t('Failed to load generated media')}</p>
                <Button
                  variant='outline'
                  onClick={() => void artifacts.refetch()}
                >
                  {t('Retry')}
                </Button>
              </div>
            )}
            {!previewFailed && videoUrl && (
              <div className='bg-muted/40 flex min-h-64 min-w-0 items-center justify-center overflow-hidden rounded-lg p-3 sm:p-5'>
                <MediaPreview
                  className='mx-auto max-h-[min(56vh,560px)] w-auto max-w-full rounded-md bg-black object-contain'
                  type='video'
                  src={videoUrl}
                  label={t('Generated video')}
                  onError={() => setPreviewFailed(true)}
                />
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  )
}
