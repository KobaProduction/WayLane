import { useTheme } from '@/shared/lib/theme-provider'
import { DEFAULT_MONACO_CODE_EDITOR_OPTIONS } from '@/shared/lib/code-editor-defaults'
import { Dialog, DialogContent } from './dialog'
import { useIsMobile } from '@/shared/lib/use-mobile'
import { cn } from '@/shared/lib/utils'
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { EditorExitButton, EditorExpandButton, EditorLoadingOverlay } from './editor-fullscreen-controls'

const MonacoEditor = lazy(() => import('@/shared/lib/monaco-editor'))
const MobileCodeAceEditor = lazy(() => import('./mobile-code-ace-editor'))

export type CodeEditorPanelProps = {
  value: string
  onChange: (value: string) => void
  /** Monaco language id (default `json`). Mobile Ace uses mapped mode. */
  language?: string
  readOnly?: boolean
  /** Merged into {@link DEFAULT_MONACO_CODE_EDITOR_OPTIONS} (desktop only). */
  monacoOptions?: Record<string, unknown>
  onValidate?: (markers: any[]) => void
  /** Editor instance: Monaco `IStandaloneCodeEditor` or Ace editor. */
  onMount?: (editor: any) => void
  /** Desktop Monaco only. */
  onDidBlur?: () => void
  /** Show maximize/minimize chrome (matches core-config / client-template modals). */
  enableFullscreen?: boolean
  /** Notified when fullscreen toggles (e.g. hide modal footer while expanded). */
  onFullscreenChange?: (fullscreen: boolean) => void
  /**
   * When the hosting dialog closes, fullscreen is cleared.
   * Pass the same flag as `Dialog` `open` when used inside a modal.
   */
  dialogOpen?: boolean
  /**
   * Tailwind classes for the bordered container when not fullscreen.
   * @default core-config style heights
   */
  embeddedContainerClassName?: string
  /** Extra class on outer wrapper (border host). */
  className?: string
  footer?: ReactNode
}

export function relayoutCodeEditorInstance(editor: unknown) {
  if (!editor || typeof editor !== 'object') return
  const e = editor as { layout?: () => void; resize?: () => void }
  if (typeof e.layout === 'function') e.layout()
  if (typeof e.resize === 'function') e.resize()
}

function useFullscreenTracking(
  dialogOpen: boolean, enabled: boolean, fullscreen: boolean,
  setFullscreen: (fullscreen: boolean) => void, onChange?: (fullscreen: boolean) => void,
) {
  useEffect(() => {
    if (dialogOpen === false) {
      setFullscreen(false)
    }
  }, [dialogOpen])

  useEffect(() => {
    if (!enabled) return
    return () => setFullscreen(false)
  }, [enabled])

  useEffect(() => {
    onChange?.(fullscreen)
  }, [fullscreen, onChange])
}

function useResponsiveEditorLayout(relayoutEditor: () => void) {
  useEffect(() => {
    const handleResize = () => {
      setTimeout(() => relayoutEditor(), 100)
    }
    const handleOrientationChange = () => {
      setTimeout(() => relayoutEditor(), 300)
    }
    window.addEventListener('resize', handleResize)
    window.addEventListener('orientationchange', handleOrientationChange)
    return () => {
      window.removeEventListener('resize', handleResize)
      window.removeEventListener('orientationchange', handleOrientationChange)
    }
  }, [relayoutEditor])
}

function useEditorReadyLayout(editorInstance: unknown, isEditorFullscreen: boolean, isEditorReady: boolean, relayoutEditor: () => void) {
  useEffect(() => {
    if (!editorInstance || !isEditorReady) return
    setTimeout(() => relayoutEditor(), 150)
  }, [editorInstance, isEditorFullscreen, isEditorReady, relayoutEditor])
}

type CodeEditorBodyProps = Pick<CodeEditorPanelProps, 'value' | 'onChange' | 'readOnly' | 'monacoOptions' | 'onValidate'> & {
  language: string
  isMobile: boolean
  resolvedTheme: 'light' | 'dark'
  handleEditorDidMount: (editor: any) => void
}

function CodeEditorBody({ value, onChange, language, readOnly, monacoOptions, onValidate, isMobile, resolvedTheme, handleEditorDidMount }: CodeEditorBodyProps) {
  const fallback = <div className="h-full min-h-[200px] w-full" aria-busy />
  const monacoOptionsMerged = { ...DEFAULT_MONACO_CODE_EDITOR_OPTIONS, readOnly, ...monacoOptions } as const
  if (isMobile) {
    return (
      <Suspense fallback={fallback}>
        <MobileCodeAceEditor value={value} language={language} theme={resolvedTheme} onChange={onChange} onLoad={handleEditorDidMount} readOnly={readOnly} />
      </Suspense>
    )
  }

  return (
    <Suspense fallback={fallback}>
      <MonacoEditor
        height="100%"
        defaultLanguage={language}
        language={language}
        value={value}
        theme={resolvedTheme === 'dark' ? 'vs-dark' : 'light'}
        onChange={v => onChange(v ?? '')}
        onValidate={onValidate}
        onMount={handleEditorDidMount}
        options={monacoOptionsMerged as any}
      />
    </Suspense>
  )
}

type Translate = ReturnType<typeof useTranslation>['t']
type FullscreenChrome = {
  handleToggleFullscreen: () => void
  t: Translate
  editor: ReactNode
  footer?: ReactNode
}

function EditorFullscreenPreview(props: FullscreenChrome & Pick<CodeEditorPanelProps, 'embeddedContainerClassName' | 'className'> & { isEditorReady: boolean }) {
  const { embeddedContainerClassName, className, isEditorReady, handleToggleFullscreen, t, editor, footer } = props
  return (
    <div
      className={cn('bg-background relative flex flex-col rounded-lg border', embeddedContainerClassName, className)}
      dir="ltr"
      style={{
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {!isEditorReady && <EditorLoadingOverlay />}
      <EditorExpandButton onClick={handleToggleFullscreen} label={t('fullscreen', { defaultValue: 'Fullscreen' })} />
      <div className="relative min-h-0 flex-1" style={{ minHeight: 0 }}>
        {editor}
      </div>
      {footer}
    </div>
  )
}

function EditorFullscreenDialog(props: FullscreenChrome & { isEditorFullscreen: boolean; editorInstance: any }) {
  const { isEditorFullscreen, handleToggleFullscreen, t, editor, editorInstance, footer } = props
  // The nested Radix dialog needs its own focus trap over the host dialog.
  return (
    <Dialog
      open={isEditorFullscreen}
      onOpenChange={open => {
        if (!open) handleToggleFullscreen()
      }}
    >
      <DialogContent
        className="flex h-[100dvh] max-h-[100dvh] w-[100dvw] max-w-[100dvw] flex-col gap-0 rounded-none border-none p-0 sm:h-[calc(100vh-4rem)] sm:max-h-[calc(100vh-4rem)] sm:max-w-[95vw] sm:rounded-lg sm:border sm:p-0 [&>button[class*='top-6']]:hidden"
        dir="ltr"
        onOpenAutoFocus={e => {
          e.preventDefault()
          // Focus the editor after the dialog opens
          setTimeout(() => {
            if (editorInstance) {
              if (typeof editorInstance.focus === 'function') editorInstance.focus()
            }
          }, 100)
        }}
        onPointerDownOutside={e => e.preventDefault()}
        onInteractOutside={e => e.preventDefault()}
      >
        <div className="bg-background hidden shrink-0 items-center justify-end border-b px-3 py-2.5 sm:flex sm:rounded-t-lg">
          <EditorExitButton layout="desktop" onClick={handleToggleFullscreen} label={t('exitFullscreen', { defaultValue: 'Exit fullscreen' })} />
        </div>
        <EditorExitButton layout="mobile" onClick={handleToggleFullscreen} label={t('exitFullscreen', { defaultValue: 'Exit fullscreen' })} />
        <div className="relative min-h-0 w-full flex-1">{isEditorFullscreen && editor}</div>
        {footer}
      </DialogContent>
    </Dialog>
  )
}

/**
 * Desktop Monaco + mobile Ace, optional fullscreen UI (same behavior as
 * `core-config-modal` / `client-template-modal`).
 */
export function CodeEditorPanel({
  value,
  onChange,
  language = 'json',
  readOnly,
  monacoOptions,
  onValidate,
  onMount,
  onDidBlur,
  enableFullscreen = false,
  onFullscreenChange,
  dialogOpen = true,
  embeddedContainerClassName = 'h-[calc(50vh-1rem)] sm:h-[calc(55vh-1rem)] md:h-[calc(55vh-1rem)]',
  className,
  footer,
}: CodeEditorPanelProps) {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const { resolvedTheme } = useTheme()
  const [isEditorFullscreen, setIsEditorFullscreen] = useState(false)
  const [isEditorReady, setIsEditorReady] = useState(false)
  const [editorInstance, setEditorInstance] = useState<any>(null)

  const blurDisposableRef = useRef<{ dispose: () => void } | null>(null)

  useEffect(() => () => blurDisposableRef.current?.dispose(), [])

  useFullscreenTracking(dialogOpen, enableFullscreen, isEditorFullscreen, setIsEditorFullscreen, onFullscreenChange)

  const relayoutEditor = useCallback(
    (editor = editorInstance) => {
      relayoutCodeEditorInstance(editor)
    },
    [editorInstance],
  )

  const handleToggleFullscreen = useCallback(() => {
    setIsEditorFullscreen(prev => {
      setTimeout(() => {
        relayoutEditor()
        window.dispatchEvent(new Event('resize'))
      }, 50)
      return !prev
    })
  }, [relayoutEditor])

  const handleEditorDidMount = useCallback(
    (editor: any) => {
      setIsEditorReady(true)
      setEditorInstance(editor)

      if (!isMobile) {
        blurDisposableRef.current?.dispose()
        blurDisposableRef.current = null
        if (onDidBlur && editor?.onDidBlurEditorWidget) {
          blurDisposableRef.current = editor.onDidBlurEditorWidget(() => onDidBlur())
        }
      }
      requestAnimationFrame(() => {
        relayoutCodeEditorInstance(editor)
        setTimeout(() => relayoutCodeEditorInstance(editor), 100)
      })

      onMount?.(editor)
    },
    [isMobile, onDidBlur, onMount],
  )

  useResponsiveEditorLayout(relayoutEditor)
  useEditorReadyLayout(editorInstance, isEditorFullscreen, isEditorReady, relayoutEditor)

  const editor = <CodeEditorBody {...{ value, onChange, language, readOnly, monacoOptions, onValidate, isMobile, resolvedTheme, handleEditorDidMount }} />

  if (!enableFullscreen) {
    return (
      <div className={cn('bg-background relative flex flex-col overflow-hidden rounded-lg border', embeddedContainerClassName, className)} dir="ltr">
        <div className="relative min-h-0 flex-1" style={{ minHeight: 0 }}>
          {editor}
        </div>
        {footer}
      </div>
    )
  }

  return (
    <>
      {!isEditorFullscreen && <EditorFullscreenPreview {...{ embeddedContainerClassName, className, isEditorReady, handleToggleFullscreen, t, footer }} editor={editor} />}

      <EditorFullscreenDialog {...{ isEditorFullscreen, handleToggleFullscreen, editorInstance, t, footer }} editor={editor} />
    </>
  )
}
