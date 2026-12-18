import { useCallback, useEffect, useRef, useState } from 'react'
import { useBeforeUnload, useBlocker } from 'react-router'
import { focusedHTMLElement } from './use-dialog-opener'

type DraftExitOptions = {
  open: boolean
  dirty: boolean
  busy: boolean
  isSaving: () => boolean
  finishClose: () => void
}

function useDocumentProtection({ open, dirty, isSaving }: DraftExitOptions) {
  useBeforeUnload(useCallback(event => {
    if (!open || (!dirty && !isSaving())) return
    event.preventDefault()
    event.returnValue = ''
  }, [open, dirty, isSaving]))
}

export function useDraftExit(options: DraftExitOptions) {
  const { open, dirty, busy, isSaving } = options
  const [confirmClose, setConfirmClose] = useState(false)
  const focus = useRef<HTMLElement | null>(null)
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    if (!open || currentLocation.pathname === nextLocation.pathname || nextLocation.pathname === '/login') return false
    if (!dirty && !isSaving()) return false
    focus.current = focusedHTMLElement()
    return true
  })
  useDocumentProtection(options)
  const choice = useDraftExitChoice({ ...options, confirmClose, setConfirmClose }, blocker, focus)
  return { ...choice, confirming: open && (confirmClose || blocker.state === 'blocked'), busy }
}

type DraftExitChoice = Pick<DraftExitOptions, 'open' | 'dirty' | 'isSaving' | 'finishClose'> & {
  confirmClose: boolean
  setConfirmClose: (open: boolean) => void
}

function useDraftExitChoice(options: DraftExitChoice, blocker: ReturnType<typeof useBlocker>, focus: { current: HTMLElement | null }) {
  const { open, isSaving, finishClose, confirmClose, setConfirmClose } = options
  const stay = () => {
    setConfirmClose(false)
    if (blocker.state === 'blocked') blocker.reset()
  }
  useEffect(() => {
    if (!open && (confirmClose || blocker.state === 'blocked')) stay()
  }, [open, confirmClose, blocker])
  return {
    requestClose: () => requestDraftClose(options, focus),
    stay,
    discard: () => { if (!isSaving()) proceedWithoutDraft(stay, finishClose, blocker) },
    restoreDraftFocus: () => { if (open && focus.current?.isConnected) focus.current.focus() },
  }
}

function requestDraftClose({ open, dirty, isSaving, finishClose, setConfirmClose }: DraftExitChoice, focus: { current: HTMLElement | null }) {
  if (!open || isSaving()) return
  if (!dirty) return finishClose()
  focus.current = focusedHTMLElement()
  setConfirmClose(true)
}

function proceedWithoutDraft(stay: () => void, finishClose: () => void, blocker: ReturnType<typeof useBlocker>) {
  if (blocker.state === 'blocked') return blocker.proceed()
  stay()
  finishClose()
}

export type DraftExit = ReturnType<typeof useDraftExit>
