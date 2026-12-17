import { useTheme } from '@/shared/lib/theme-provider'
import { DEFAULT_MONACO_CODE_EDITOR_OPTIONS } from '@/shared/lib/code-editor-defaults'
import { EditorExpandButton, EditorExitButton, EditorLoadingOverlay, EditorLoadingSpinner } from '@/shared/ui/editor-fullscreen-controls'
import { cn } from '@/shared/lib/utils'
import type { JsonValue } from '@waylane/xray-config-kit'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

const MonacoDiffEditor = lazy(() => import('@/shared/lib/monaco-editor').then(m => ({ default: m.DiffEditor })))

const EMBEDDED_DIFF_H = 'h-[calc(50vh-1rem)] sm:h-[calc(55vh-1rem)] md:h-[calc(55vh-1rem)]' as const

function stableStringify(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return ''
  }
}

interface ConfigDiffPanelProps {
  before: JsonValue
  after: JsonValue
  className?: string
}

function FullscreenDiffLayer({ title, isDiffReady, onExit, children }: {
  title: string; isDiffReady: boolean; onExit: () => void; children: ReactNode
}) {
  const { t } = useTranslation()
  const exitLabel = t('exitFullscreen', { defaultValue: 'Exit fullscreen' })
  return (
    <div className="bg-background fixed inset-0 z-[200] flex min-h-0 flex-col" dir="ltr">
      <div className="bg-background/95 absolute inset-0 backdrop-blur-sm" onClick={onExit} />
      {!isDiffReady && <EditorLoadingOverlay />}
      <div className="bg-background relative z-10 flex min-h-0 w-full flex-1 flex-col sm:mx-auto sm:my-8 sm:h-[calc(100vh-4rem)] sm:max-w-[95vw] sm:flex-none sm:rounded-lg sm:border sm:shadow-xl">
        <div className="bg-background hidden shrink-0 items-center justify-between rounded-t-lg border-b px-3 py-2.5 sm:flex">
          <span className="text-sm font-medium">{title}</span>
          <EditorExitButton layout="desktop" label={exitLabel} onClick={onExit} />
        </div>
        <EditorExitButton layout="mobile" label={exitLabel} onClick={onExit} />
        <div className="relative min-h-0 w-full flex-1">{children}</div>
      </div>
    </div>
  )
}

/**
 * Read-only JSON diff in a single Monaco surface (inline hunks, not side‑by‑side).
 * Fullscreen uses a `document.body` portal (same rationale as `CodeEditorPanel`).
 */
export function ConfigDiffPanel({ before, after, className }: ConfigDiffPanelProps) {
  const { t } = useTranslation()
  const { resolvedTheme } = useTheme()
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [isDiffReady, setIsDiffReady] = useState(false)
  const diffEditorRef = useRef<{ layout?: () => void } | null>(null)

  const original = useMemo(() => stableStringify(before), [before])
  const modified = useMemo(() => stableStringify(after), [after])

  const handleToggleFullscreen = useCallback(() => {
    diffEditorRef.current = null
    setIsFullscreen(v => !v)
    setIsDiffReady(false)
    setTimeout(() => {
      diffEditorRef.current?.layout?.()
      window.dispatchEvent(new Event('resize'))
    }, 50)
  }, [])

  const handleDiffMount = useCallback((diffEditor: { layout?: () => void }) => {
    diffEditorRef.current = diffEditor
    setIsDiffReady(true)
    requestAnimationFrame(() => {
      diffEditor.layout?.()
      setTimeout(() => diffEditor.layout?.(), 100)
    })
  }, [])

  useEffect(() => {
    return () => {
      diffEditorRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!isFullscreen) return
    const tId = window.setTimeout(() => diffEditorRef.current?.layout?.(), 150)
    return () => window.clearTimeout(tId)
  }, [isFullscreen])

  const theme = resolvedTheme === 'dark' ? 'vs-dark' : 'light'

  const diffOptions = useMemo(
    () =>
      ({
        ...DEFAULT_MONACO_CODE_EDITOR_OPTIONS,
        renderSideBySide: false,
        readOnly: true,
        enableSplitViewResizing: false,
        renderOverviewRuler: false,
        glyphMargin: false,
        fixedOverflowWidgets: true,
      }) as const,
    [],
  )

  const title = t('coreEditor.advanced.diffFullscreenTitle', { defaultValue: 'Diff vs last saved' })

  if (original === modified) {
    return <p className="text-muted-foreground text-sm">{t('coreEditor.advanced.noDiffChanges', { defaultValue: 'No changes.' })}</p>
  }

  const fallback = (
    <div className={cn('bg-muted/20 flex min-h-[200px] w-full items-center justify-center rounded-lg border', EMBEDDED_DIFF_H)} aria-busy>
      <EditorLoadingSpinner />
    </div>
  )

  const renderDiffEditor = () => (
    <Suspense fallback={fallback}>
      <MonacoDiffEditor height="100%" language="json" original={original} modified={modified} theme={theme} onMount={handleDiffMount} options={diffOptions as any} />
    </Suspense>
  )

  const fullscreenLayer = isFullscreen && typeof document !== 'undefined'
    ? <FullscreenDiffLayer title={title} isDiffReady={isDiffReady} onExit={handleToggleFullscreen}>{renderDiffEditor()}</FullscreenDiffLayer>
    : null

  return (
    <>
      {!isFullscreen && (
        <div className={cn('bg-background relative flex min-h-0 flex-col overflow-hidden rounded-lg border', EMBEDDED_DIFF_H, className)} dir="ltr">
          {!isDiffReady && <EditorLoadingOverlay />}
          <EditorExpandButton label={t('fullscreen', { defaultValue: 'Fullscreen' })} onClick={handleToggleFullscreen} />
          <div className="relative min-h-0 flex-1">{renderDiffEditor()}</div>
        </div>
      )}
      {fullscreenLayer ? createPortal(fullscreenLayer, document.body) : null}
    </>
  )
}
