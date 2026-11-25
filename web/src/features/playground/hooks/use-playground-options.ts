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
import { useQueries, useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'

import { handleServerError } from '@/lib/handle-server-error'
import { requireServerSuccess } from '@/lib/server-error-message'

import { getUserGroups, getUserModels } from '../api'
import { getOptionLoadErrorMessage } from '../lib'
import type { PlaygroundMode } from '../lib/media'
import { getModelsForMode } from '../lib/model-selection'

export function usePlaygroundOptions(currentGroup: string) {
  const { t } = useTranslation()

  const {
    data: groupsData,
    error: groupsError,
    isError: isGroupsError,
    isLoading: isLoadingGroups,
  } = useQuery({
    queryKey: ['playground-groups'],
    queryFn: async () => requireServerSuccess(await getUserGroups()),
  })

  const groups = groupsData ?? []
  const modelQueries = useQueries({
    queries: groups.map(({ value }) => ({
      queryKey: ['playground-models', value],
      queryFn: () => getUserModels(value),
    })),
  })
  const modelsError = modelQueries.find((query) => query.isError)?.error
  useEffect(() => {
    if (!modelsError) return

    handleServerError(
      modelsError,
      getOptionLoadErrorMessage(
        modelsError,
        t('Failed to load playground models')
      )
    )
  }, [modelsError, t])

  useEffect(() => {
    if (!isGroupsError) return

    handleServerError(
      groupsError,
      getOptionLoadErrorMessage(
        groupsError,
        t('Failed to load playground groups')
      )
    )
  }, [isGroupsError, groupsError, t])

  return {
    isLoadingModels:
      isLoadingGroups || modelQueries.some((query) => query.isPending),
    optionsForMode(mode: PlaygroundMode) {
      const available = groups.flatMap((group, index) => {
        const models = getModelsForMode(modelQueries[index].data ?? [], mode)
        return models.length ? [{ group, models }] : []
      })
      const selected =
        available.find(({ group }) => group.value === currentGroup) ??
        available.find(({ group }) => group.value === 'default') ??
        available[0]
      return {
        group: selected?.group.value ?? '',
        groups: available.map(({ group }) => group),
        models: selected?.models ?? [],
      }
    },
  }
}
