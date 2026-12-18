import { useRef, type MouseEvent } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { readDetailUuid, subscriptionDetailSearch } from './subscription-detail-location'

export function openFromRow(event: MouseEvent<HTMLElement>) {
  if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
  const target = event.target
  if (!(target instanceof Element) || target.closest('a,button,input,[role="checkbox"],[data-selection-cell]')) return
  if (window.getSelection()?.toString()) return
  event.currentTarget.querySelector<HTMLAnchorElement>('[data-subscription-link]')?.click()
}

export function useSubscriptionDetailNavigation() {
  const { search, state } = useLocation()
  const navigate = useNavigate()
  const opener = useRef<HTMLElement | null>(null)
  const listRoot = useRef<HTMLDivElement | null>(null)
  const uuid = readDetailUuid(search)
  const remember = (element: HTMLElement) => { opener.current = element }
  const restoreFocus = () => {
    const row = listRoot.current?.querySelector<HTMLElement>(`[data-subscription-link="${uuid}"]`)
    const target = opener.current?.isConnected ? opener.current : row ?? listRoot.current
    target?.focus({ preventScroll: true })
  }
  const close = () => {
    if (state?.subscriptionDetailFromList === true) void navigate(-1)
    else void navigate({ search: subscriptionDetailSearch(search, null) }, { replace: true, preventScrollReset: true })
  }
  return { uuid, listRoot, close, restoreFocus, remember }
}

export function useCatalogDialogFocus() {
  const trigger = useRef<HTMLElement | null>(null)
  return {
    onOpenAutoFocus: () => { trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null },
    onCloseAutoFocus: (event: Event) => {
      if (!trigger.current?.isConnected) return
      event.preventDefault()
      trigger.current.focus({ preventScroll: true })
    },
  }
}
