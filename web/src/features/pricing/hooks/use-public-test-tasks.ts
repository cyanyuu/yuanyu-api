import { useQuery } from '@tanstack/react-query'

import { api } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

export type PublicTestTask = {
  id: string
  model: string
  status: string
  created_at: number
  duration_ms: number
  can_withdraw?: boolean
  background_task?: boolean
  request_effort?: string
}

export function usePublicTestTasks(enabled = true) {
  const userId = useAuthStore((state) => state.auth.user?.id)
  return useQuery({
    queryKey: ['public-test-tasks', userId],
    queryFn: async ({ signal }): Promise<PublicTestTask[]> => {
      const response = await api.get('/api/public-tests/mine', { signal })
      return requireServerSuccess(response.data).data
    },
    enabled: enabled && Boolean(userId),
    refetchInterval: (query) =>
      query.state.data?.some(
        (task) => task.status === 'queued' || task.status === 'processing'
      )
        ? 5000
        : 15000,
    refetchIntervalInBackground: true,
    retry: false,
    meta: { errorToast: false },
  })
}
