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
import { useEffect, useRef } from 'react'

declare global {
  interface Window {
    turnstile?: {
      render: (element: HTMLElement, options: Record<string, unknown>) => string
      remove: (widgetId: string) => void
    }
  }
}

interface TurnstileProps {
  siteKey: string
  onVerify: (token: string) => void
  onExpire?: () => void
  onError?: () => void
  action?: string
  className?: string
}

export function Turnstile({
  siteKey,
  onVerify,
  onExpire,
  onError,
  action,
  className,
}: TurnstileProps) {
  const ref = useRef<HTMLDivElement | null>(null)
  const callbacks = useRef({ onVerify, onExpire, onError })

  useEffect(() => {
    callbacks.current = { onVerify, onExpire, onError }
  }, [onVerify, onExpire, onError])

  useEffect(() => {
    let widgetId: string | undefined
    let disposed = false
    const fail = () => {
      if (disposed) return
      if (!window.turnstile) document.querySelector('#cf-turnstile')?.remove()
      callbacks.current.onExpire?.()
      callbacks.current.onError?.()
    }
    const render = () => {
      if (
        disposed ||
        widgetId !== undefined ||
        !ref.current ||
        !window.turnstile
      ) {
        return
      }
      try {
        widgetId = window.turnstile.render(ref.current, {
          sitekey: siteKey,
          action,
          callback: (token: string) => {
            if (!disposed) callbacks.current.onVerify(token)
          },
          'error-callback': fail,
          'expired-callback': () => {
            if (!disposed) callbacks.current.onExpire?.()
          },
          'timeout-callback': fail,
          size: 'flexible',
        })
      } catch {
        fail()
      }
    }

    const scriptId = 'cf-turnstile'
    let script = document.querySelector<HTMLScriptElement>('#cf-turnstile')
    if (!script && !window.turnstile) {
      script = document.createElement('script')
      script.id = scriptId
      script.src =
        'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
      script.async = true
      script.defer = true
      document.head.appendChild(script)
    }
    script?.addEventListener('load', render)
    script?.addEventListener('error', fail)
    render()
    const timeout = window.setTimeout(() => {
      if (!window.turnstile) fail()
    }, 12000)
    return () => {
      disposed = true
      window.clearTimeout(timeout)
      script?.removeEventListener('load', render)
      script?.removeEventListener('error', fail)
      if (widgetId !== undefined) window.turnstile?.remove(widgetId)
    }
  }, [siteKey, action])

  return <div ref={ref} className={className} />
}
