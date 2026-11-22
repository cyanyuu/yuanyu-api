import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { useAuthStore } from '@/stores/auth-store'

import { usePublicTestTasks } from '../hooks/use-public-test-tasks'

// Mounted at the app root so navigation and closing the test dialog do not
// stop completion delivery. User-specific receipts survive page reloads.
export function PublicTestNotifications() {
  const { t } = useTranslation()
  const userId = useAuthStore((state) => state.auth.user?.id)
  const tasks = usePublicTestTasks()
  const client = useQueryClient()
  const delivered = useRef(new Set<string>())
  useEffect(() => {
    if (!userId || useAuthStore.getState().auth.user?.id !== userId) return
    const storageKey = `yuanyuapi:pelican-notifications:v1:${userId}`
    let seen: string[] = []
    try {
      const stored: unknown = JSON.parse(
        localStorage.getItem(storageKey) || '[]'
      )
      if (Array.isArray(stored)) {
        seen = stored.filter(
          (value): value is string => typeof value === 'string'
        )
      }
    } catch {
      /* Storage can be unavailable; the in-memory guard still works. */
    }
    for (const task of tasks.data || []) {
      if (
        !task.background_task ||
        ['queued', 'processing', 'withdrawn'].includes(task.status)
      ) {
        continue
      }
      const receipt = `${task.id}:${task.status}`
      const key = `${userId}:${receipt}`
      if (seen.includes(receipt) || delivered.current.has(key)) continue
      delivered.current.add(key)
      seen.push(receipt)
      try {
        localStorage.setItem(storageKey, JSON.stringify(seen.slice(-500)))
      } catch {
        /* Keep the current session usable. */
      }
      const title =
        task.status === 'completed'
          ? t('Pelican test completed: {{model}}', { model: task.model })
          : t('Pelican test failed: {{model}}', { model: task.model })
      if (task.status === 'completed') {
        toast.success(title, {
          duration: 12000,
          action: {
            label: t('View result'),
            onClick: () =>
              window.open(
                `/api/public-tests/${task.id}/svg`,
                '_blank',
                'noopener,noreferrer'
              ),
          },
        })
      } else {
        toast.error(title, {
          duration: 12000,
          description: t(
            'Open the model card to view your task status. A failed task is not automatically regenerated.'
          ),
        })
      }
      void client.invalidateQueries({ queryKey: ['public-tests'] })
    }
  }, [tasks.data, userId, client, t])
  return null
}
