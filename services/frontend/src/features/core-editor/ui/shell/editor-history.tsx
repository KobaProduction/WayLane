import { History, Redo2, Undo2 } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { $fetch } from '@/shared/api/http'
import type { CoreEditorSession } from '../../lib/core-editor-session'

type Version = { revision: number; created_at: string }

export function EditorHistory({ session }: { session: CoreEditorSession }) {
  const { t, i18n } = useTranslation()
  const [open, setOpen] = useState(false)
  const [versions, setVersions] = useState<Version[]>([])
  const [selected, setSelected] = useState<number>()
  const [base, setBase] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const url = '/api/cores/history/' + session.engine + '/' + session.documentId
  const blocked = session.saving || session.navigationDirty || session.dirty || !session.revision
  async function show() {
    setOpen(true)
    setVersions([])
    setSelected(undefined)
    setBase(session.revision)
    setBusy(true)
    setFailed(false)
    try { setVersions(await $fetch<Version[]>(url)) }
    catch { setFailed(true) }
    finally { setBusy(false) }
  }
  async function save() {
    if (!selected || busy || blocked || base !== session.revision) return
    setBusy(true)
    try {
      if (!session.openVersion) return
      const draft = await $fetch<Parameters<NonNullable<CoreEditorSession['openVersion']>>[1]>(
        url + '/' + selected + '/draft', { retry: 0 })
      await session.openVersion(selected, draft)
      setOpen(false)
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
    {session.documentId && session.openVersion && session.revision && <>
      <Button type="button" variant="outline" size="sm" onClick={() => void show()} disabled={blocked}
        aria-label={t('coreEditor.presentation.history')} title={t('coreEditor.presentation.history')}>
        <History /> v{session.revision}
      </Button>
      <Dialog open={open} onOpenChange={value => { if (!busy) setOpen(value) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('coreEditor.presentation.history')} · {session.name}</DialogTitle>
            <DialogDescription>{t('coreEditor.presentation.restoreHint')}</DialogDescription>
          </DialogHeader>
          {busy && <p role="status">{t('coreEditor.blaze.pageLoading')}</p>}
          {(failed || base !== session.revision) && <p role="alert">{t('coreEditor.session.serverChanged')}</p>}
          {!busy && !failed && !versions.length && <p>{t('coreEditor.presentation.noHistory')}</p>}
          <div className="grid max-h-[45vh] gap-2 overflow-auto">
            {versions.map(v => <Button key={v.revision} variant={selected === v.revision ? 'default' : 'outline'}
              aria-pressed={selected === v.revision} onClick={() => setSelected(v.revision)}>
              v{v.revision} · {new Date(v.created_at).toLocaleString(i18n.language)}
            </Button>)}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>{t('cancel')}</Button>
            <Button disabled={!selected || failed || blocked || busy || base !== session.revision}
              onClick={() => void save()}>{t('coreEditor.presentation.restore')} {selected ? 'v' + selected : ''}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>}
  </div>
}
