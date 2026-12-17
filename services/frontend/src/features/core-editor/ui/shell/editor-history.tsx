import { History, Redo2, Undo2 } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { $fetch } from '@/shared/api/http'
import type { CoreEditorSession } from '../../lib/core-editor-session'
import {
  editorHistoryTarget, editorHistoryUrl, historyRestorer, isSameHistoryTarget, stageEditorHistoryDraft,
  type CoreEditorArchivedDraft, type CoreEditorHistoryTarget,
} from '../../model/core-editor-history'

type Version = { revision: number; created_at: string }

export function EditorHistory({ session }: { session: CoreEditorSession }) {
  const { t, i18n } = useTranslation()
  const [open, setOpen] = useState(false)
  const [versions, setVersions] = useState<Version[]>([])
  const [selected, setSelected] = useState<number>()
  const [base, setBase] = useState<CoreEditorHistoryTarget | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const latest = useRef<CoreEditorSession | null>(null)
  useLayoutEffect(() => {
    latest.current = session
    return () => { latest.current = null }
  }, [session])
  const target = editorHistoryTarget(session)
  const blocked = !historyRestorer(target, session)
  const stale = base !== null && !isSameHistoryTarget(base, target)

  async function show() {
    if (!target || blocked) return
    setOpen(true)
    setVersions([])
    setSelected(undefined)
    setBase(target)
    setBusy(true)
    setFailed(false)
    try { setVersions(await $fetch<Version[]>(editorHistoryUrl(target), { retry: 0 })) }
    catch { setFailed(true) }
    finally { setBusy(false) }
  }
  async function save() {
    if (!base || !selected || busy || failed) return
    setBusy(true)
    try {
      const loaded = await stageEditorHistoryDraft(base, selected, () => latest.current, () =>
        $fetch<CoreEditorArchivedDraft>(editorHistoryUrl(base) + '/' + selected + '/draft', { retry: 0 }))
      if (loaded) setOpen(false)
      else setFailed(true)
    } catch { setFailed(true) }
    finally { setBusy(false) }
  }
  return <div className="ms-auto flex items-center gap-1">
    {(['undo', 'redo'] as const).map(key => {
      const Icon = key === 'undo' ? Undo2 : Redo2
      const title = t('coreEditor.presentation.' + key)
      return <Button key={key} type="button" size="icon" variant="ghost" className="size-8"
        title={title} aria-label={title} disabled={!session[key] || session.saving} onClick={session[key]}><Icon /></Button>
    })}
    {target && <>
      <Button type="button" variant="outline" size="sm" onClick={() => void show()} disabled={blocked}
        aria-label={t('coreEditor.presentation.history')} title={t('coreEditor.presentation.history')}>
        <History /> v{target.revision}
      </Button>
      <Dialog open={open} onOpenChange={value => { if (!busy) setOpen(value) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('coreEditor.presentation.history')} · {session.name}</DialogTitle>
            <DialogDescription>{t('coreEditor.presentation.restoreHint')}</DialogDescription>
          </DialogHeader>
          {busy && <p role="status">{t('coreEditor.blaze.pageLoading')}</p>}
          {stale && <p role="alert">{t('coreEditor.session.serverChanged')}</p>}
          {failed && !stale && <p role="alert">{t('coreEditor.session.historyUnavailable')}</p>}
          {!busy && !failed && !stale && !versions.length && <p>{t('coreEditor.presentation.noHistory')}</p>}
          <div className="grid max-h-[45vh] gap-2 overflow-auto">
            {!stale && versions.map(v => <Button key={v.revision} variant={selected === v.revision ? 'default' : 'outline'}
              aria-pressed={selected === v.revision} onClick={() => setSelected(v.revision)}>
              v{v.revision} · {new Date(v.created_at).toLocaleString(i18n.language)}
            </Button>)}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>{t('cancel')}</Button>
            <Button disabled={!selected || failed || blocked || busy || stale}
              onClick={() => void save()}>{t('coreEditor.presentation.restore')} {selected ? 'v' + selected : ''}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>}
  </div>
}
