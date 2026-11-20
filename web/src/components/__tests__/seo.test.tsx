import {
  createRootRoute,
  createRoute,
  createRouter,
  createMemoryHistory,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router'
import { act, render, waitFor } from '@testing-library/react'
import i18next from 'i18next'
import { afterEach, expect, it } from 'vitest'

import { SEO } from '../seo'

afterEach(async () => {
  document.head.innerHTML = ''
  await i18next.changeLanguage('en')
})

it('updates metadata across public and private navigation and language changes', async () => {
  const script = document.createElement('script')
  script.id = 'seo-config'
  script.type = 'application/json'
  script.textContent = JSON.stringify({
    name: 'yuanyuapi',
    origin: 'https://gateway.example',
    image: '',
    pages: [
      {
        path: '/',
        title: 'AI API Gateway',
        description: 'Gateway description',
        indexable: true,
      },
      {
        path: '/pricing',
        title: 'Pricing',
        description: 'Pricing description',
        indexable: true,
      },
    ],
  })
  document.head.append(script)
  const root = createRootRoute({
    component: () => (
      <>
        <SEO />
        <Outlet />
      </>
    ),
  })
  const routes = ['/', '/pricing', '/dashboard'].map((path) =>
    createRoute({ getParentRoute: () => root, path, component: () => <main /> })
  )
  const router = createRouter({
    routeTree: root.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ['/?aff=secret'] }),
  })
  render(<RouterProvider router={router} />)
  await waitFor(() => expect(document.title).toBe('yuanyuapi | AI API Gateway'))
  expect(document.querySelector('link[rel="canonical"]')).toHaveAttribute(
    'href',
    'https://gateway.example/'
  )

  await act(() => router.navigate({ to: '/pricing' }))
  expect(document.title).toBe('yuanyuapi | Pricing')
  expect(document.querySelector('meta[name="description"]')).toHaveAttribute(
    'content',
    'Pricing description'
  )
  expect(document.querySelector('meta[property="og:url"]')).toHaveAttribute(
    'content',
    'https://gateway.example/pricing'
  )

  i18next.addResourceBundle('zhCN', 'translation', { Pricing: '价格' })
  await act(() => i18next.changeLanguage('zhCN'))
  expect(document.title).toBe('yuanyuapi | 价格')
  expect(document.documentElement.lang).toBe('zh-CN')

  await act(() => router.navigate({ to: '/dashboard' }))
  expect(document.querySelector('meta[name="robots"]')).toHaveAttribute(
    'content',
    'noindex,follow'
  )
  expect(document.querySelector('link[rel="canonical"]')).toBeNull()
  expect(document.querySelector('meta[property="og:url"]')).toBeNull()
  expect(document.querySelectorAll('meta[name="description"]')).toHaveLength(1)
})
