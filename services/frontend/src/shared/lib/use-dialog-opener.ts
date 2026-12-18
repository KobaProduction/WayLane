import { useCallback, useRef } from 'react'

export function focusedHTMLElement() {
  const active = document.activeElement
  return active instanceof HTMLElement && active !== document.body ? active : null
}

export function useDialogOpener() {
  const opener = useRef<HTMLElement | null>(null)
  const capture = useCallback((element?: HTMLElement | null) => { opener.current = element ?? focusedHTMLElement() }, [])
  const restore = useCallback(() => { if (opener.current?.isConnected) opener.current.focus() }, [])
  return { capture, restore }
}
