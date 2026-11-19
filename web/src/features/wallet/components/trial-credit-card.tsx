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
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, ChevronDown, Gift } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { Progress } from '@/components/ui/progress'
import { toIntlLocale } from '@/i18n/languages'
import { formatQuota } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import { requireServerSuccess } from '@/lib/server-error-message'

import { claimTrialCredit, getTrialCreditStatus } from '../api'

const Turnstile = lazy(() =>
  import('@/components/turnstile').then((module) => ({
    default: module.Turnstile,
  }))
)

export function TrialCreditCard({ onClaimed }: { onClaimed?: () => void }) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const [verifying, setVerifying] = useState(false)
  const [verificationFailed, setVerificationFailed] = useState(false)
  const [widgetKey, setWidgetKey] = useState(0)
  const claiming = useRef(false)
  const query = useQuery({
    queryKey: ['trial-credit'],
    queryFn: async () =>
      requireServerSuccess(await getTrialCreditStatus()).data,
    refetchInterval: (state) => {
      const data = state.state.data
      return data?.enabled &&
        data.claim &&
        !data.can_claim &&
        data.next_quota > 0
        ? 60000
        : false
    },
  })
  const mutation = useMutation({
    mutationFn: async (token: string) =>
      requireServerSuccess(await claimTrialCredit(token)),
    retry: false,
    onError: (error) =>
      handleServerError(
        error,
        t('Unable to claim trial credit, please try again')
      ),
    onSuccess: async () => {
      toast.success(t('Trial credit claimed'))
      onClaimed?.()
      await queryClient.invalidateQueries({ queryKey: ['trial-credit'] })
    },
    onSettled: () => {
      claiming.current = false
      setVerifying(false)
      setVerificationFailed(false)
      setWidgetKey((key) => key + 1)
    },
  })
  const submit = mutation.mutate
  const verify = useCallback(
    (token: string) => {
      if (claiming.current) return
      claiming.current = true
      setVerifying(false)
      submit(token)
    },
    [submit]
  )
  const fail = useCallback(() => setVerificationFailed(true), [])

  useEffect(() => {
    if (!verifying) return
    const timeout = window.setTimeout(() => setVerificationFailed(true), 15000)
    return () => window.clearTimeout(timeout)
  }, [verifying, widgetKey])

  if (query.isPending) {
    return null
  }
  if (query.isError || !query.data) {
    return (
      <div className='col-span-full min-w-0'>
        <ErrorState
          title={t('Unable to load trial credit')}
          onRetry={() => void query.refetch()}
        />
      </div>
    )
  }
  const data = query.data
  if (!data.enabled) return null
  const subscription = data.subscription
  const expired =
    !subscription ||
    subscription.status !== 'active' ||
    subscription.end_time * 1000 <= Date.now()

  const hasNext = data.next_quota > 0 && (!data.claim || !expired)
  const remaining =
    subscription && !expired
      ? Math.max(0, subscription.amount_total - subscription.amount_used)
      : 0
  let amountLabel = t('Trial credit')
  let badgeLabel = data.claim && expired ? t('Expired') : t('Completed')
  if (hasNext) {
    amountLabel = data.can_claim ? t('Available today') : t('Next release')
    badgeLabel = data.can_claim ? t('Available today') : t('Waiting')
  }

  return (
    <Card
      className='wallet-trial-card col-span-full min-w-0 gap-0 py-0'
      data-card-hover='false'
    >
      <Collapsible>
        <div className='wallet-trial-main'>
          <div className='wallet-trial-identity'>
            <span className='flex items-center gap-2 text-sm font-medium'>
              <Gift className='wallet-trial-gift size-4' aria-hidden='true' />
              {t('Trial credit')}
            </span>
            <Badge
              variant='outline'
              className={
                hasNext && data.can_claim
                  ? 'border-primary/20 bg-primary/5 text-primary'
                  : undefined
              }
            >
              {badgeLabel}
            </Badge>
          </div>
          <div className='wallet-trial-offer'>
            <div className='flex flex-wrap items-baseline gap-x-2 gap-y-1'>
              <p className='text-muted-foreground text-sm'>{amountLabel}</p>
              <p className='wallet-trial-amount' aria-label={amountLabel}>
                {formatQuota(hasNext ? data.next_quota : remaining)}
              </p>
            </div>
            {data.claim && (
              <p className='text-muted-foreground text-xs'>
                {expired
                  ? t('Trial credit has expired or is unavailable')
                  : t('Trial credit remaining: {{amount}}', {
                      amount: formatQuota(remaining),
                    })}
              </p>
            )}
          </div>
          <div className='wallet-trial-progress'>
            <p className='text-sm font-medium'>
              {t('Claimed {{claimed}} of {{days}} days', {
                claimed: data.claimed_days,
                days: data.total_days,
              })}
            </p>
            <Progress
              value={data.claimed_days}
              max={data.total_days}
              aria-label={t('Claim progress')}
            />
            {hasNext && !data.can_claim && data.next_claim_at > 0 && (
              <p className='text-muted-foreground text-xs'>
                {t('Next claim at {{time}}', {
                  time: new Date(data.next_claim_at * 1000).toLocaleString(
                    toIntlLocale(i18n.resolvedLanguage || i18n.language)
                  ),
                })}
              </p>
            )}
          </div>
          <div className='wallet-trial-tools'>
            {hasNext && (
              <div className='wallet-trial-actions'>
                {verifying && !mutation.isPending && (
                  <div
                    aria-label={t('Trial credit verification')}
                    className='w-full max-w-sm'
                  >
                    <Suspense fallback={<LoadingState inline />}>
                      <Turnstile
                        key={widgetKey}
                        siteKey={data.site_key}
                        action='trial_credit'
                        onVerify={verify}
                        onExpire={fail}
                        onError={fail}
                      />
                    </Suspense>
                  </div>
                )}
                {verificationFailed && (
                  <p role='alert' className='text-destructive text-sm'>
                    {t(
                      'Verification is taking too long or failed. Please retry.'
                    )}
                  </p>
                )}
                <Button
                  className='wallet-trial-claim'
                  disabled={
                    !data.can_claim ||
                    mutation.isPending ||
                    (verifying && !verificationFailed)
                  }
                  onClick={() => {
                    if (!data.turnstile_enabled) {
                      if (claiming.current) return
                      claiming.current = true
                      mutation.mutate('')
                      return
                    }
                    setVerificationFailed(false)
                    setWidgetKey((key) => key + 1)
                    setVerifying(true)
                  }}
                >
                  {mutation.isPending
                    ? t('Claiming...')
                    : t('Claim trial credit')}
                  <ArrowUpRight className='size-4' aria-hidden='true' />
                </Button>
              </div>
            )}
            <CollapsibleTrigger
              render={
                <Button
                  variant='ghost'
                  size='sm'
                  className='group wallet-trial-rules'
                />
              }
            >
              {t('Rules')}
              <ChevronDown
                className='size-3.5 transition-transform group-aria-expanded:rotate-180'
                aria-hidden='true'
              />
            </CollapsibleTrigger>
          </div>
        </div>
        <CollapsibleContent>
          <div className='wallet-trial-notes'>
            <p>
              {t(
                'One schedule per account. Claims are at least 24 hours apart. Verification failure does not affect normal top-ups.'
              )}
            </p>
            {data.claim && (
              <p>
                {t(
                  'Use Subscription First or Subscription Only in billing preferences to spend trial credit. Wallet balance is separate.'
                )}
              </p>
            )}
            {subscription && (
              <p>
                {t('Expires at {{time}}', {
                  time: new Date(subscription.end_time * 1000).toLocaleString(
                    toIntlLocale(i18n.resolvedLanguage || i18n.language)
                  ),
                })}
              </p>
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  )
}
