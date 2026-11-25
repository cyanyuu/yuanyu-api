import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Bike } from 'lucide-react'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { Dialog } from '@/components/dialog'
import { EmptyState } from '@/components/empty-state'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Combobox } from '@/components/ui/combobox'
import { Label } from '@/components/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { GeneratedImageCard } from '@/features/playground/components/media/generated-image-card'
import { api } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import {
  type PublicTestTask,
  usePublicTestTasks,
} from '../hooks/use-public-test-tasks'
import type { PricingModel } from '../types'

type PublicTest = {
  id: string
  model: string
  status: string
  created_at: number
  duration_ms: number
  can_withdraw?: boolean
  request_effort?: string
}
type PublicTestPage = { items: PublicTest[]; next_before: number }

export function PublicTests(props: { model: PricingModel }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [visited, setVisited] = useState(false)
  return (
    <>
      <Button
        variant='outline'
        size='sm'
        onClick={() => {
          setVisited(true)
          setOpen(true)
        }}
      >
        <Bike className='size-4' />
        {t('Pelican test')}
      </Button>
      {visited && (
        <PublicTestDialog
          model={props.model}
          open={open}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

function PublicTestDialog(props: {
  model: PricingModel
  open: boolean
  onClose: () => void
}) {
  const { t } = useTranslation()
  const id = useId()
  const client = useQueryClient()
  const user = useAuthStore((state) => state.auth.user)
  const [selectedGroup, setSelectedGroup] = useState('')
  const [consent, setConsent] = useState(false)
  const [withdraw, setWithdraw] = useState<PublicTest | null>(null)
  const [previewFailed, setPreviewFailed] = useState(false)
  const [requestId, setRequestId] = useState<string | null>(null)
  const model = props.model
  const supported = model.supported_endpoint_types?.includes('openai')
  const groups = (model?.enable_groups || []).filter(
    (value) => value !== 'default'
  )
  const group = groups.includes(selectedGroup)
    ? selectedGroup
    : groups.find((item) => item === user?.group) || groups[0] || ''
  const gallery = useInfiniteQuery({
    queryKey: ['public-tests', user?.id, model.model_name],
    initialPageParam: 0,
    queryFn: async ({ pageParam, signal }): Promise<PublicTestPage> => {
      const response = await api.get('/api/public-tests', {
        params: { before: pageParam, model: model.model_name },
        signal,
      })
      return requireServerSuccess(response.data).data
    },
    getNextPageParam: (page) => page.next_before || undefined,
    enabled: props.open,
  })
  const ownTasks = usePublicTestTasks(props.open)
  const activeTask = ownTasks.data?.find(
    (task) => task.status === 'queued' || task.status === 'processing'
  )
  const generation = useMutation({
    mutationFn: async (testId: string): Promise<PublicTest> => {
      const response = await api.post(
        '/pg/public-tests',
        {
          request_id: testId,
          publish_result: consent,
          model: model?.model_name,
          group,
        },
        { skipErrorHandler: true }
      )
      return requireServerSuccess(response.data).data
    },
    retry: false,
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['public-tests'] })
      void client.invalidateQueries({ queryKey: ['public-test-tasks'] })
    },
    onError: (error) => handleServerError(error),
  })
  const checkStatus = useMutation({
    mutationFn: async (): Promise<PublicTest> => {
      const response = await api.get(`/api/public-tests/${requestId}/status`)
      return requireServerSuccess(response.data).data
    },
    onSuccess: (entry) => {
      client.setQueryData<PublicTestTask[]>(
        ['public-test-tasks', user?.id],
        (tasks) => tasks?.map((task) => (task.id === entry.id ? entry : task))
      )
      void client.invalidateQueries({ queryKey: ['public-tests'] })
    },
    onError: (error) => handleServerError(error),
  })
  const withdrawal = useMutation({
    mutationFn: async (entry: PublicTest) =>
      requireServerSuccess(
        (await api.delete(`/api/public-tests/${entry.id}`)).data
      ),
    onSuccess: () => {
      setWithdraw(null)
      void client.invalidateQueries({ queryKey: ['public-tests'] })
      void client.invalidateQueries({ queryKey: ['public-test-tasks'] })
    },
    onError: (error) => handleServerError(error),
  })
  const current =
    ownTasks.data?.find((task) => task.id === requestId) ||
    checkStatus.data ||
    generation.data
  const entries = gallery.data?.pages.flatMap((page) => page.items) || []
  const terminal = current && !['queued', 'processing'].includes(current.status)
  const failureMessages: Record<string, string> = {
    interrupted: t(
      'The background task was interrupted. It will not be automatically regenerated.'
    ),
    upstream_timeout: t(
      'The upstream proxy timed out while waiting for the model. No result was published. This is not a context length error.'
    ),
    stream_incomplete: t(
      'The upstream stream ended before completion. No result was published.'
    ),
    truncated: t(
      'The upstream stopped at its output limit before returning a complete SVG. Reasoning tokens may share this limit. Generated tokens follow normal billing rules.'
    ),
    empty_output: t(
      'The upstream returned no final text. Reasoning alone is not an SVG result. Generated tokens follow normal billing rules.'
    ),
    invalid_svg: t(
      'The returned SVG is malformed or contains unsupported or unsafe content. Generated tokens follow normal billing rules.'
    ),
    invalid_response: t(
      'The upstream response did not contain a readable text result.'
    ),
    upstream_error: t(
      'The upstream request failed or its output was blocked. No result was published.'
    ),
    response_too_large: t(
      'The upstream response exceeded the public test size limit. No result was published.'
    ),
    failed: t(
      'The model did not return a complete, safe SVG. Any generated tokens follow normal billing rules.'
    ),
  }
  const taskStatusLabels: Record<string, string> = {
    ...failureMessages,
    queued: t('Queued'),
    processing: t('Generating...'),
    completed: t('SVG published'),
  }
  return (
    <>
      <Dialog
        open={props.open}
        onOpenChange={(value) => {
          if (!value) props.onClose()
        }}
        title={`${t('Pelican test')} · ${model.model_name}`}
        description={t(
          'Compare text models drawing a pelican riding a bicycle in SVG. Results are public.'
        )}
        contentClassName='sm:max-w-[min(1152px,94vw)]'
        contentHeight='min(76dvh, 850px)'
      >
        <div className='grid items-start gap-6 lg:grid-cols-[320px_minmax(0,1fr)]'>
          <section className='grid min-w-0 gap-4'>
            <h2 className='font-semibold'>{t('Pelican riding a bicycle')}</h2>
            <p className='text-muted-foreground text-sm'>
              {t(
                'Every model receives the same prompt and an output limit of 32768 tokens. Reasoning starts at max and falls back only when the upstream explicitly rejects it. This text generation test uses your own quota.'
              )}
            </p>
            {!user ? (
              <Button
                nativeButton={false}
                render={
                  <Link to='/sign-in' search={{ redirect: '/pricing' }} />
                }
              >
                {t('Login')}
              </Button>
            ) : (
              <form
                className='grid gap-4'
                onSubmit={(event) => {
                  event.preventDefault()
                  if (
                    !consent ||
                    !supported ||
                    !group ||
                    activeTask ||
                    generation.isPending ||
                    requestId
                  ) {
                    return
                  }
                  const testId = crypto.randomUUID()
                  setRequestId(testId)
                  generation.mutate(testId)
                }}
              >
                <div className='grid gap-2'>
                  <Label htmlFor={`${id}-model`}>{t('Model')}</Label>
                  <p
                    id={`${id}-model`}
                    className='text-sm font-medium break-all'
                  >
                    {model.model_name}
                  </p>
                </div>
                {!supported && (
                  <p role='status' className='text-muted-foreground text-sm'>
                    {t('No chat models available')}
                  </p>
                )}
                <div className='grid gap-2'>
                  <Label htmlFor={`${id}-group`}>{t('Group')}</Label>
                  <Combobox
                    id={`${id}-group`}
                    options={groups.map((value) => ({ value, label: value }))}
                    value={group}
                    onValueChange={(value) => setSelectedGroup(value || '')}
                    disabled={Boolean(requestId)}
                  />
                </div>
                <div className='space-y-2 rounded-lg border p-3'>
                  <p className='text-sm font-medium'>{t('Prompt')}</p>
                  <p className='text-muted-foreground text-sm'>
                    {t(
                      'Generate an animated looping SVG of a pelican riding a bicycle. The wheels spin, pedals rotate, the pelican’s legs move in sync with the pedals, physically coherent, smooth infinite loop. Use only native SVG animateTransform, NO JavaScript. Return only the full standalone SVG code, no explanations, no extra text.'
                    )}
                  </p>
                </div>
                <div className='flex items-start gap-2'>
                  <Checkbox
                    id={`${id}-consent`}
                    checked={consent}
                    onCheckedChange={(value) => setConsent(value === true)}
                    disabled={Boolean(requestId)}
                  />
                  <Label
                    htmlFor={`${id}-consent`}
                    className='text-sm leading-relaxed'
                  >
                    {t(
                      'Use my quota for the pelican SVG test and publish the result for everyone to see.'
                    )}
                  </Label>
                </div>
                {!requestId && (
                  <Button
                    type='submit'
                    disabled={
                      !consent ||
                      !supported ||
                      !group ||
                      generation.isPending ||
                      Boolean(activeTask)
                    }
                  >
                    {t('Run and publish')}
                  </Button>
                )}
                {generation.isPending && (
                  <LoadingState inline message={t('Generating...')} />
                )}
                {requestId && !generation.isPending && (
                  <>
                    {current?.request_effort && (
                      <p className='text-muted-foreground text-sm'>
                        {t('Request reasoning effort: {{effort}}', {
                          effort: current.request_effort,
                        })}
                      </p>
                    )}
                    <p role='status' className='text-sm'>
                      {current &&
                      ['queued', 'processing'].includes(current.status)
                        ? t(
                            'Task submitted. You can close this dialog; you will be notified when it finishes.'
                          )
                        : t(
                            current?.status === 'completed'
                              ? 'SVG published'
                              : 'Check the test status before starting another generation. Charges follow the normal generation billing rules.'
                          )}
                    </p>
                    {current && failureMessages[current.status] && (
                      <p role='alert' className='text-destructive text-sm'>
                        {failureMessages[current.status]}
                      </p>
                    )}
                    <Button
                      variant='outline'
                      type='button'
                      disabled={checkStatus.isPending}
                      onClick={() => checkStatus.mutate()}
                    >
                      {t('Check test status')}
                    </Button>
                    {generation.isError && !terminal && (
                      <Button
                        variant='outline'
                        type='button'
                        onClick={() => generation.mutate(requestId)}
                      >
                        {t('Retry')}
                      </Button>
                    )}
                    {terminal && (
                      <Button
                        variant='outline'
                        type='button'
                        onClick={() => {
                          setRequestId(null)
                          generation.reset()
                          checkStatus.reset()
                          setConsent(false)
                        }}
                      >
                        {t('New test')}
                      </Button>
                    )}
                  </>
                )}
              </form>
            )}
          </section>
          <Tabs defaultValue='results' className='min-w-0 gap-4'>
            <TabsList variant='line'>
              <TabsTrigger value='results'>
                {t('Public test results')}
              </TabsTrigger>
              {user && (
                <TabsTrigger value='tasks'>{t('My test tasks')}</TabsTrigger>
              )}
            </TabsList>
            {user && (
              <TabsContent value='tasks' className='space-y-2'>
                {ownTasks.isLoading && <LoadingState />}
                {ownTasks.isError && (
                  <Button
                    variant='outline'
                    onClick={() => void ownTasks.refetch()}
                  >
                    {t('Retry')}
                  </Button>
                )}
                {(ownTasks.data || [])
                  .filter(
                    (task) =>
                      task.model === model.model_name &&
                      task.status !== 'withdrawn'
                  )
                  .slice(0, 10)
                  .map((task) => (
                    <div
                      key={task.id}
                      className='flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm'
                    >
                      <div className='min-w-0 space-y-1'>
                        <p className='break-all'>{task.model}</p>
                        <p role='status'>
                          {taskStatusLabels[task.status] || t('Failed')}
                        </p>
                      </div>
                      <Button
                        variant='ghost'
                        size='sm'
                        onClick={() => setWithdraw(task)}
                      >
                        {t('Delete test result')}
                      </Button>
                    </div>
                  ))}
                {activeTask && (
                  <p className='text-muted-foreground text-sm'>
                    {t(
                      'Task submitted. You can close this dialog; you will be notified when it finishes.'
                    )}
                  </p>
                )}
              </TabsContent>
            )}
            <TabsContent value='results' className='space-y-4'>
              {gallery.isLoading && <LoadingState />}
              {gallery.isError && (
                <Button
                  variant='outline'
                  onClick={() => void gallery.refetch()}
                >
                  {t('Retry')}
                </Button>
              )}
              {!gallery.isLoading &&
                !gallery.isError &&
                entries.length === 0 && (
                  <EmptyState
                    icon={Bike}
                    title={t('No public tests yet')}
                    description={t(
                      'Shared results will appear here after a successful test.'
                    )}
                  />
                )}
              <div className='grid items-start gap-4 sm:grid-cols-2'>
                {entries.map((entry) => (
                  <article key={entry.id} className='min-w-0 space-y-2'>
                    <GeneratedImageCard
                      image={{ src: `/api/public-tests/${entry.id}/svg` }}
                      filename={`yuanyuapi-pelican-${entry.id}`}
                      onError={() => setPreviewFailed(true)}
                    />
                    <div className='flex items-start justify-between gap-2'>
                      <div className='min-w-0'>
                        <p
                          className='truncate text-sm font-medium'
                          title={entry.model}
                        >
                          {entry.model}
                        </p>
                        <p className='text-muted-foreground text-xs'>
                          {t('Generation time: {{seconds}} seconds', {
                            seconds: formatNumber(entry.duration_ms / 1000),
                          })}
                        </p>
                      </div>
                      {entry.can_withdraw && (
                        <Button
                          size='sm'
                          variant='ghost'
                          onClick={() => setWithdraw(entry)}
                        >
                          {t('Delete test result')}
                        </Button>
                      )}
                    </div>
                  </article>
                ))}
              </div>
              {previewFailed && (
                <p role='alert' className='text-destructive text-sm'>
                  {t('Media preview failed. Please try again.')}
                </p>
              )}
              {gallery.hasNextPage && (
                <Button
                  variant='outline'
                  disabled={gallery.isFetchingNextPage}
                  onClick={() => void gallery.fetchNextPage()}
                >
                  {t('Load more')}
                </Button>
              )}
            </TabsContent>
          </Tabs>
        </div>
      </Dialog>
      <ConfirmDialog
        open={Boolean(withdraw)}
        onOpenChange={(value) => {
          if (!value && !withdrawal.isPending) setWithdraw(null)
        }}
        title={t('Delete test result')}
        desc={t(
          'Delete this test result? Its SVG will be removed and will no longer be public. Generation charges are not refunded.'
        )}
        confirmText={t('Delete test result')}
        destructive
        isLoading={withdrawal.isPending}
        handleConfirm={() => {
          if (withdraw) withdrawal.mutate(withdraw)
        }}
      />
    </>
  )
}
