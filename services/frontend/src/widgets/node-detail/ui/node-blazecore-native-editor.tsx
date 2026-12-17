import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { $fetch } from '@/shared/api/http'
import { Button } from '@/shared/ui/button'
import { Textarea } from '@/shared/ui/textarea'
import { CodeEditorPanel } from '@/shared/ui/code-editor-panel'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { NATIVE_TEMPLATE_TYPES, appendNativeTemplate, type NativeTemplateType } from '@/entities/core-config'

const NATIVE_TEMPLATE_LABELS: Record<NativeTemplateType, string> = {
  'reality-server': 'REALITY · server',
  'hysteria2-server': 'Hysteria2 · server',
  'wireguard-server': 'WireGuard · server',
  'amneziawg-server': 'AmneziaWG · server',
  'wireguard-client': 'WireGuard · client',
  'amneziawg-client': 'AmneziaWG · client',
  'round-robin': 'Round-robin · group',
  'selector': 'Selector · group',
  'url-test': 'URL-test · group',
  'multi-hop': 'Multi-hop · chain',
}
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/shared/ui/alert-dialog'

type NativeSnapshot = { revision: number; entries: Record<string, unknown>[]; publications: Record<string, unknown>[] }

type Props = {
  base: string
  generation: number
  revision: number
  disabled: boolean
  onApplied: () => Promise<void>
}

type NativeEntries = Record<string, unknown>[]
type Toggle = (value: boolean | ((current: boolean) => boolean)) => void

interface NativeContentProps {
  pending: boolean
  loadedRevision: number | null
  loadError: boolean
  plainInput: boolean
  setPlainInput: Toggle
  template: NativeTemplateType
  setTemplate: (template: NativeTemplateType) => void
  parsed: NativeEntries | null
  insertTemplate: () => void
  draft: string
  setDraft: (value: string) => void
  open: boolean
  publicationsDraft: string
  setPublicationsDraft: (value: string) => void
  parsedPublications: NativeEntries | null
  revision: number
  close: () => void
  canSave: boolean
  setConfirm: (open: boolean) => void
}

interface NativePublicationsProps extends Pick<NativeContentProps, 'pending' | 'publicationsDraft' | 'setPublicationsDraft' | 'parsedPublications'> {
  tr: (key: string) => string
}

function NativePublications({ pending, publicationsDraft, setPublicationsDraft, parsedPublications, tr }: NativePublicationsProps) {
  return (
    <div className="space-y-2 border-t pt-3">
      <h4 className="text-sm font-semibold">{tr('nativePublicTitle')}</h4>
      <p className="text-xs text-muted-foreground">{tr('nativePublicHint')}</p>
      <Textarea aria-label={tr('nativePublicTitle')} value={publicationsDraft}
        onChange={event => setPublicationsDraft(event.target.value)} disabled={pending} spellCheck={false}
        autoCapitalize="off" autoComplete="off" autoCorrect="off" rows={8}
        className="min-h-28 resize-y font-mono text-xs" />
      {parsedPublications === null ? <p role="alert" className="text-xs text-destructive">{tr('nativePublicInvalid')}</p> : null}
    </div>
  )
}

function NativeEditorContent(props: NativeContentProps) {
  const { t } = useTranslation()
  const tr = (key: string) => t('nodes.blazecore.' + key)
  const { pending, loadedRevision, loadError, plainInput, setPlainInput, template, setTemplate, parsed, insertTemplate,
    draft, setDraft, open, publicationsDraft, setPublicationsDraft, parsedPublications, revision, close, canSave, setConfirm } = props
  return (
    <DialogContent className="flex max-h-[92dvh] w-[calc(100vw-1.5rem)] max-w-5xl min-w-0 flex-col overflow-y-auto">
      <DialogHeader>
        <DialogTitle>{tr('nativeTitle')}</DialogTitle>
        <DialogDescription>{tr('nativeWarning')}</DialogDescription>
      </DialogHeader>
      {pending && loadedRevision === null ? <p role="status" className="text-sm text-muted-foreground">{tr('nativeLoading')}</p> : null}
      {loadError ? <p role="alert" className="text-sm text-destructive">{tr('nativeLoadFailed')}</p> : null}
      {!loadError && loadedRevision !== null ? <>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">{tr('revision')}: {loadedRevision}</p>
          <Button type="button" size="sm" variant="outline" disabled={pending}
            onClick={() => setPlainInput(value => !value)}>
            {tr(plainInput ? 'nativeCodeMode' : 'nativePlainMode')}
          </Button>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Select value={template} onValueChange={value => setTemplate(value as NativeTemplateType)} disabled={pending}>
            <SelectTrigger className="w-full sm:w-64" aria-label={tr('nativeTemplateChoice')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {NATIVE_TEMPLATE_TYPES.map(kind => (
                <SelectItem key={kind} value={kind}>{NATIVE_TEMPLATE_LABELS[kind]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button type="button" size="sm" variant="outline" disabled={pending || parsed === null}
            onClick={insertTemplate}>{tr('nativeAddTemplate')}</Button>
        </div>
        <p className="text-xs text-muted-foreground">{tr('nativeTemplateHint')}</p>
        {plainInput ? <Textarea aria-label={tr('nativePlainMode')} value={draft}
          onChange={event => setDraft(event.target.value)} disabled={pending} spellCheck={false}
          autoCapitalize="off" autoComplete="off" autoCorrect="off" rows={18}
          className="h-[46dvh] min-h-56 resize-y font-mono text-xs sm:h-[58dvh]" /> :
          <CodeEditorPanel value={draft} onChange={setDraft} language="json" readOnly={pending}
            enableFullscreen dialogOpen={open}
            embeddedContainerClassName="h-[46dvh] min-h-56 sm:h-[58dvh]" />}
        <NativePublications pending={pending} publicationsDraft={publicationsDraft} setPublicationsDraft={setPublicationsDraft}
          parsedPublications={parsedPublications} tr={tr} />
        {parsed === null ? <p role="alert" className="text-xs text-destructive">{tr('nativeInvalid')}</p> : null}
        {revision !== loadedRevision ? <p role="alert" className="text-xs text-destructive">{tr('nativeStale')}</p> : null}
      </> : null}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={pending} onClick={close}>{tr('cancel')}</Button>
        <Button type="button" disabled={!canSave} onClick={() => setConfirm(true)}>{tr('nativeApply')}</Button>
      </DialogFooter>
    </DialogContent>
  )
}

function nativeEntryArray(input: string, maximum: number): NativeEntries | null {
  try {
    const value: unknown = JSON.parse(input)
    if (!Array.isArray(value) || value.length > maximum) return null
    if (value.some(entry => !entry || typeof entry !== 'object' || Array.isArray(entry))) return null
    return value as NativeEntries
  } catch {
    return null
  }
}

/** Explicit operator action: never fetch or cache credential-bearing JSON in a list view. */
export function NodeBlazeCoreNativeEditor({ base, generation, revision, disabled, onApplied }: Props) {
  const { t } = useTranslation()
  const tr = (key: string) => t('nodes.blazecore.' + key)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('[]')
  const [publicationsDraft, setPublicationsDraft] = useState('[]')
  const [loadedRevision, setLoadedRevision] = useState<number | null>(null)
  const [original, setOriginal] = useState('[]')
  const [originalPublications, setOriginalPublications] = useState('[]')
  const [pending, setPending] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [plainInput, setPlainInput] = useState(false)
  const [template, setTemplate] = useState<NativeTemplateType>('wireguard-server')
  const parsed = useMemo(() => nativeEntryArray(draft, 32), [draft])
  const parsedPublications = useMemo(() => nativeEntryArray(publicationsDraft, 16), [publicationsDraft])

  const canSave = !disabled && !pending && !loadError && loadedRevision !== null &&
    revision === loadedRevision && parsed !== null && parsedPublications !== null &&
    (original !== draft || originalPublications !== publicationsDraft)

  function insertTemplate() {
    if (pending || parsed === null) return
    const next = appendNativeTemplate(parsed, template)
    if (next === null) {
      toast.error(tr('nativeTemplateLimit'))
      return
    }
    setDraft(JSON.stringify(next, null, 2))
  }

  async function load() {
    if (disabled) return
    setOpen(true); setLoadError(false); setPending(true); setLoadedRevision(null)
    try {
      const snapshot = await $fetch<NativeSnapshot>(base + '/native')
      const formatted = JSON.stringify(snapshot.entries, null, 2)
      const publicRoutes = JSON.stringify(snapshot.publications ?? [], null, 2)
      setDraft(formatted); setOriginal(formatted)
      setPublicationsDraft(publicRoutes); setOriginalPublications(publicRoutes)
      setLoadedRevision(snapshot.revision)
    } catch {
      setLoadError(true)
      toast.error(tr('nativeLoadFailed'))
    } finally { setPending(false) }
  }

  function close() {
    if (pending) return
    setOpen(false); setConfirm(false); setPlainInput(false)
    setDraft('[]'); setOriginal('[]')
    setPublicationsDraft('[]'); setOriginalPublications('[]'); setLoadedRevision(null)
  }

  async function apply() {
    if (!canSave || parsed === null || parsedPublications === null || loadedRevision === null) return
    setPending(true)
    try {
      await $fetch(base + '/native', { method: 'PUT', body: {
        expected_generation: generation, expected_revision: loadedRevision,
        entries: parsed, publications: parsedPublications,
      } })
      toast.success(tr('queued'))
      setPending(false); close()
      await onApplied()
    } catch {
      setPending(false); setConfirm(false)
      toast.error(tr('nativeSaveFailed'))
    }
  }

  return <section className="space-y-2 border-t pt-4" aria-label={tr('nativeTitle')}>
    <h3 className="text-sm font-semibold">{tr('nativeTitle')}</h3>
    <p className="text-xs text-muted-foreground">{tr('nativeDescription')}</p>
    <Button size="sm" variant="outline" disabled={disabled} onClick={() => void load()}>{tr('nativeOpen')}</Button>
    <Dialog open={open} onOpenChange={value => { if (!value) close() }}>
      <NativeEditorContent {...{ pending, loadedRevision, loadError, plainInput, setPlainInput, template, setTemplate, parsed, insertTemplate,
        draft, setDraft, open, publicationsDraft, setPublicationsDraft, parsedPublications, revision, close, canSave, setConfirm }} />
    </Dialog>
    <AlertDialog open={confirm} onOpenChange={setConfirm}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{tr('nativeApply')}</AlertDialogTitle>
          <AlertDialogDescription>{tr('nativeConfirm')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{tr('cancel')}</AlertDialogCancel>
          <AlertDialogAction disabled={!canSave} onClick={event => { event.preventDefault(); void apply() }}>{tr('confirm')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>
}
