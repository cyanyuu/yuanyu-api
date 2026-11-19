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
import { zodResolver } from '@hookform/resolvers/zod'
import i18next from 'i18next'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'

import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { formatQuota } from '@/lib/format'

import {
  SettingsForm,
  SettingsFormGrid,
  SettingsSwitchContent,
  SettingsSwitchItem,
} from '../components/settings-form-layout'
import { SettingsPageFormActions } from '../components/settings-page-context'
import { SettingsSection } from '../components/settings-section'
import { useUpdateOption } from '../hooks/use-update-option'
import { defaultTrialCreditSettings } from './trial-credit-defaults'

const schema = z
  .object({
    enabled: z.boolean(),
    turnstile_enabled: z.boolean(),
    quota: z.number().int().min(1).max(2147483647),
    daily_quotas: z
      .array(z.number().int().min(1).max(2147483647))
      .min(1)
      .max(30),
    valid_days: z.number().int().min(1).max(365),
    daily_budget: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    total_budget: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  })
  .refine(
    (value) =>
      !value.enabled ||
      (value.daily_budget >= Math.max(...value.daily_quotas) &&
        value.total_budget >= Math.max(...value.daily_quotas)),
    {
      error: () =>
        i18next.t('Trial credit budgets must cover at least one claim'),
      path: ['daily_budget'],
    }
  )

type Values = z.infer<typeof schema>

export function TrialCreditSettingsSection(props: { value?: string }) {
  const { t } = useTranslation()
  const update = useUpdateOption()
  let values: Values
  try {
    const saved = JSON.parse(props.value || defaultTrialCreditSettings)
    values = schema.parse({
      ...saved,
      daily_quotas: saved.daily_quotas ?? [saved.quota],
    })
  } catch {
    values = schema.parse(JSON.parse(defaultTrialCreditSettings))
  }
  const form = useForm<Values>({ resolver: zodResolver(schema), values })
  const dailyQuotas = form.watch('daily_quotas')
  const scheduleDays = Array.from(
    { length: dailyQuotas.length },
    (_, index) => index + 1
  )
  const numericFields = [
    {
      name: 'valid_days',
      label: t('Validity after the final scheduled day (days)'),
      min: 1,
      max: 365,
    },
    {
      name: 'daily_budget',
      label: t('Daily trial credit budget'),
      min: 0,
      max: Number.MAX_SAFE_INTEGER,
    },
    {
      name: 'total_budget',
      label: t('Total trial credit budget'),
      min: 0,
      max: Number.MAX_SAFE_INTEGER,
    },
  ] as const

  async function save(data: Values) {
    await update.mutateAsync({
      key: 'TrialCreditSetting',
      value: JSON.stringify({ ...data, quota: data.daily_quotas[0] }),
    })
    form.reset(data)
  }

  return (
    <SettingsSection title={t('Trial credit')}>
      <Form {...form}>
        <SettingsForm onSubmit={form.handleSubmit(save)}>
          <SettingsPageFormActions
            onSave={form.handleSubmit(save)}
            isSaving={update.isPending}
            isSaveDisabled={!form.formState.isDirty}
          />
          <p className='text-muted-foreground text-sm'>
            {t(
              'One schedule per account. Claims are at least 24 hours apart. Changes apply only to new participants.'
            )}
          </p>
          {(
            [
              { name: 'enabled', label: t('Enable trial credit claims') },
              {
                name: 'turnstile_enabled',
                label: t('Verify with Turnstile when claiming trial credit'),
              },
            ] as const
          ).map((item) => (
            <FormField
              key={item.name}
              control={form.control}
              name={item.name}
              render={({ field }) => (
                <SettingsSwitchItem>
                  <SettingsSwitchContent>
                    <FormLabel>{item.label}</FormLabel>
                  </SettingsSwitchContent>
                  <FormControl>
                    <Switch
                      checked={field.value}
                      onCheckedChange={field.onChange}
                      disabled={update.isPending}
                    />
                  </FormControl>
                </SettingsSwitchItem>
              )}
            />
          ))}
          <p className='text-muted-foreground text-sm'>
            {t(
              'Uses the keys in Authentication > Bot Protection. The login and registration verification switch is independent.'
            )}
          </p>
          <SettingsFormGrid>
            <FormItem>
              <FormLabel htmlFor='trial-credit-days'>
                {t('Trial credit days')}
              </FormLabel>
              <Input
                id='trial-credit-days'
                type='number'
                min={1}
                max={30}
                step={1}
                value={dailyQuotas.length}
                disabled={update.isPending}
                onChange={(event) => {
                  const days = event.currentTarget.valueAsNumber
                  if (!Number.isInteger(days) || days < 1 || days > 30) return
                  form.setValue(
                    'daily_quotas',
                    Array.from(
                      { length: days },
                      (_, index) =>
                        dailyQuotas[index] ?? dailyQuotas.at(-1) ?? 50000
                    ),
                    { shouldDirty: true, shouldValidate: true }
                  )
                }}
              />
            </FormItem>
            {scheduleDays.map((day) => (
              <FormField
                key={day}
                control={form.control}
                name={`daily_quotas.${day - 1}`}
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Day {{day}} quota', { day })}</FormLabel>
                    <FormControl>
                      <Input
                        type='number'
                        min={1}
                        max={2147483647}
                        step={1}
                        {...field}
                        disabled={update.isPending}
                        onChange={(event) =>
                          field.onChange(
                            event.target.value === ''
                              ? 0
                              : Number(event.target.value)
                          )
                        }
                      />
                    </FormControl>
                    <p className='text-muted-foreground text-xs'>
                      {formatQuota(field.value)}
                    </p>
                    <FormMessage />
                  </FormItem>
                )}
              />
            ))}
            {numericFields.map((item) => (
              <FormField
                key={item.name}
                control={form.control}
                name={item.name}
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{item.label}</FormLabel>
                    <FormControl>
                      <Input
                        type='number'
                        min={item.min}
                        max={item.max}
                        step={1}
                        {...field}
                        onChange={(event) =>
                          field.onChange(
                            event.target.value === ''
                              ? 0
                              : Number(event.target.value)
                          )
                        }
                        disabled={update.isPending}
                      />
                    </FormControl>
                    {item.name !== 'valid_days' && (
                      <p className='text-muted-foreground text-xs'>
                        {formatQuota(field.value)}
                      </p>
                    )}
                    <FormMessage />
                  </FormItem>
                )}
              />
            ))}
          </SettingsFormGrid>
          <p className='text-muted-foreground text-sm'>
            {t('Schedule total: {{amount}}', {
              amount: formatQuota(
                dailyQuotas.reduce((total, quota) => total + quota, 0)
              ),
            })}
          </p>
          <p className='text-muted-foreground text-sm'>
            {t(
              'All stages expire together: first claim plus schedule days minus one, plus the validity above. Late claims do not extend expiry.'
            )}
          </p>
          <p className='text-muted-foreground text-sm'>
            {t(
              'Budgets count all awarded credit, including unused and expired credit. Daily budgets reset at 00:00 UTC. Zero budget prevents claims.'
            )}
          </p>
        </SettingsForm>
      </Form>
    </SettingsSection>
  )
}
