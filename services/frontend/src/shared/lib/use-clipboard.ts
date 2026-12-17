import { useState, useCallback } from 'react'

function copyWithCopyEvent(text: string): boolean {
  let written = false
  const onCopy = (event: ClipboardEvent) => {
    if (!event.clipboardData) return
    event.clipboardData.setData('text/plain', text)
    event.preventDefault()
    written = true
  }

  document.addEventListener('copy', onCopy)
  try {
    return document.execCommand('copy') && written
  } catch {
    return false
  } finally {
    document.removeEventListener('copy', onCopy)
  }
}

async function copyWithModernClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch (err) {
    console.error('Clipboard API failed:', err)
    return false
  }
}

function createCopyTextarea(text: string): HTMLTextAreaElement {
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.style.position = 'fixed'
  textarea.style.left = '-9999px'
  textarea.style.top = '-9999px'
  textarea.setAttribute('readonly', '')
  return textarea
}

function copyWithTextarea(text: string): boolean {
  const textarea = createCopyTextarea(text)
  document.body.appendChild(textarea)
  textarea.focus()
  textarea.select()

  try {
    const successful = document.execCommand('copy')
    document.body.removeChild(textarea)
    return successful
  } catch {
    document.body.removeChild(textarea)
    return false
  }
}

async function copyToClipboard(text: string): Promise<boolean> {
  // Try the modern clipboard API first (required for iOS).
  if (navigator.clipboard && window.isSecureContext && await copyWithModernClipboard(text)) return true

  // In insecure contexts, prefer a copy event: a focus-trapping Radix dialog
  // can leave execCommand copying an empty textarea selection while reporting success.
  if (copyWithCopyEvent(text)) return true

  // Last resort: select a hidden textarea and keep multiline content intact.
  return copyWithTextarea(text)
}

type CopyFeedback = {
  timeout: number
  setError: (error: Error | null) => void
  handleCopyResult: (value: boolean) => void
}

function useCopyText({ timeout, setError, handleCopyResult }: CopyFeedback) {
  return useCallback(async (text: string) => {
    try {
      if (await copyToClipboard(text)) {
        handleCopyResult(true)
        setError(null)
        return true
      }
      setError(new Error('useClipboard: copyToClipboard failed'))
      handleCopyResult(false)
      return false
    } catch (err) {
      setError(err instanceof Error ? err : new Error('useClipboard: copyToClipboard failed'))
      handleCopyResult(false)
      return false
    }
  }, [timeout])
}

export function useClipboard({ timeout = 1500 } = {}) {
  const [error, setError] = useState<Error | null>(null)
  const [copied, setCopied] = useState(false)
  const [copyTimeout, setCopyTimeout] = useState<number | null>(null)

  function handleCopyResult(value: boolean) {
    window.clearTimeout(copyTimeout!)
    setCopyTimeout(window.setTimeout(() => setCopied(false), timeout))
    setCopied(value)
  }

  const copy = useCopyText({ timeout, setError, handleCopyResult })
  const reset = () => {
    setCopied(false)
    setError(null)
    window.clearTimeout(copyTimeout!)
  }

  return { copy, reset, error, copied }
}
