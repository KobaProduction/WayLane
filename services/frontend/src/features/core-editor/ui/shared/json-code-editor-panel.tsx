import { CodeEditorPanel } from '@/shared/ui/code-editor-panel'
import { cn } from '@/shared/lib/utils'
import type { editor } from 'monaco-editor'

interface JsonCodeEditorPanelProps {
  value: string
  onChange: (next: string) => void
  className?: string
  readOnly?: boolean
  /** When false, exits fullscreen (use hosting dialog `open` inside modals). */
  dialogOpen?: boolean
  /** Fires when the editor text area loses focus (e.g. to commit draft state). Desktop Monaco only. */
  onDidBlur?: () => void
  /** Desktop Monaco JSON diagnostics (same as {@link CodeEditorPanel}). */
  onValidate?: (markers: any[]) => void
  /** Access the mounted Desktop Monaco editor to reveal a validated issue. */
  onMount?: (instance: editor.IStandaloneCodeEditor) => void
}

/**
 * JSON editor with desktop Monaco / mobile Ace, fullscreen, and shared options
 * (same stack as `CodeEditorPanel` in core-config / client-template modals).
 */
export function JsonCodeEditorPanel({ value, onChange, className, readOnly, onDidBlur, dialogOpen = true, onValidate, onMount }: JsonCodeEditorPanelProps) {
  return (
    <CodeEditorPanel
      value={value}
      onChange={onChange}
      language="json"
      readOnly={readOnly}
      onDidBlur={onDidBlur}
      onValidate={onValidate}
      onMount={onMount}
      enableFullscreen
      dialogOpen={dialogOpen}
      className={cn(className)}
    />
  )
}
