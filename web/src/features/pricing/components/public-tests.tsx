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
import { GeneratedImageCard } from '@/features/playground/components/media/generated-image-card'
import { api } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import type { PricingModel } from '../types'

type PublicTest = {
  id: string
  model: string
  status: string
  created_at: number
  duration_ms: number
  can_withdraw?: boolean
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
  const groups = model?.enable_groups || []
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
        { timeout: 0, skipErrorHandler: true }
      )
      return requireServerSuccess(response.data).data
    },
    retry: false,
    onSuccess: () =>
      void client.invalidateQueries({ queryKey: ['public-tests'] }),
    onError: (error) => handleServerError(error),
  })
  const checkStatus = useMutation({
    mutationFn: async (): Promise<PublicTest> => {
      const response = await api.get(`/api/public-tests/${requestId}/status`)
      return requireServerSuccess(response.data).data
    },
    onSuccess: () =>
      void client.invalidateQueries({ queryKey: ['public-tests'] }),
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
    },
    onError: (error) => handleServerError(error),
  })
  const current = checkStatus.data || generation.data
  const entries = gallery.data?.pages.flatMap((page) => page.items) || []
  const terminal = current && current.status !== 'processing'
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
                'Every model receives the same prompt and an output limit of 8192 tokens. This is a text generation test, billed to your own quota.'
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
                      'Generate a self-contained animated SVG of a pelican riding a bicycle. Animate the rotating wheels and pedaling legs in a seamless loop using CSS keyframes or SVG SMIL. Do not use JavaScript or external resources. Return only the SVG code, without Markdown fences or explanation.'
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
                      !consent || !supported || !group || generation.isPending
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
                    <p role='status' className='text-sm'>
                      {t(
                        current?.status === 'completed'
                          ? 'SVG published'
                          : 'Check the test status before starting another generation. Charges follow the normal generation billing rules.'
                      )}
                    </p>
                    {current?.status === 'failed' && (
                      <p role='alert' className='text-destructive text-sm'>
                        {t(
                          'The model did not return a complete, safe SVG. Any generated tokens follow normal billing rules.'
                        )}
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
          <section
            className='min-w-0 space-y-4'
            aria-label={t('Public test results')}
          >
            <h2 className='font-semibold'>{t('Public test results')}</h2>
            {gallery.isLoading && <LoadingState />}
            {gallery.isError && (
              <Button variant='outline' onClick={() => void gallery.refetch()}>
                {t('Retry')}
              </Button>
            )}
            {!gallery.isLoading && !gallery.isError && entries.length === 0 && (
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
                        {t('Withdraw result')}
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
          </section>
        </div>
      </Dialog>
      <ConfirmDialog
        open={Boolean(withdraw)}
        onOpenChange={(value) => {
          if (!value && !withdrawal.isPending) setWithdraw(null)
        }}
        title={t('Withdraw result')}
        desc={t(
          'This result will no longer be publicly visible. Generation charges are not refunded.'
        )}
        confirmText={t('Withdraw result')}
        isLoading={withdrawal.isPending}
        handleConfirm={() => {
          if (withdraw) withdrawal.mutate(withdraw)
        }}
      />
    </>
  )
}
