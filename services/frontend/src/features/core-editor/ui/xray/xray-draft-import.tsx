import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Upload } from 'lucide-react'
import { hasPermission, useAdmin } from '@/entities/administrator'
import { Button } from '@/shared/ui/button'
import { useCoreEditorStore } from '../../model/core-editor-store'
import { acceptsXrayDraftFile, isNewXrayDraft, readXrayDraftFile } from '../../model/xray-draft-file'

function useImportGate(enabled: boolean) {
  const guard = useRef({ enabled: false, generation: 0 })
  useLayoutEffect(() => {
    guard.current = { enabled, generation: guard.current.generation + 1 }
    return () => { guard.current = { enabled: false, generation: guard.current.generation + 1 } }
  }, [enabled])
  return guard
}

function mayStageFile(sameView: boolean, originalText: string) {
  const live = useCoreEditorStore.getState()
  return sameView && acceptsXrayDraftFile(live) && originalText === live.monacoJson
}

async function stageXrayFile(file: File, sameView: () => boolean, fail: () => void) {
  const original = useCoreEditorStore.getState().monacoJson
  try {
    const text = await readXrayDraftFile(file)
    if (!mayStageFile(sameView(), original)) return
    if (text === null) fail()
    else useCoreEditorStore.getState().setMonacoJson(text, { dirty: true })
  } catch { if (sameView()) fail() }
}

function useFreshXrayImport(enabled: boolean) {
  const guard = useImportGate(enabled)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const locked = useRef(false)

  async function importFile(file: File) {
    if (locked.current || !guard.current.enabled) return
    const generation = guard.current.generation
    locked.current = true
    setBusy(true)
    setFailed(false)
    try { await stageXrayFile(file, () => guard.current.generation === generation, () => setFailed(true)) }
    finally { locked.current = false; setBusy(false) }
  }
  return { busy, failed, importFile }
}

export function XrayDraftImport({ active }: { active: boolean }) {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const fresh = useCoreEditorStore(isNewXrayDraft)
  const clean = useCoreEditorStore(acceptsXrayDraftFile)
  const visible = active && fresh && hasPermission(admin, 'cores', 'create')
  const { busy, failed, importFile } = useFreshXrayImport(visible && clean)
  const input = useRef<HTMLInputElement>(null)
  if (!visible) return null
  return <div className="space-y-2">
    <Button type="button" size="sm" variant="outline" aria-describedby="xray-import-draft-hint"
      disabled={!clean || busy} onClick={() => input.current?.click()}>
      <Upload className="size-4" aria-hidden />{t('coreEditor.xrayFile.importDraft')}
    </Button>
    <input ref={input} type="file" accept=".json,application/json" hidden
      onChange={event => {
        const file = event.currentTarget.files?.[0]
        if (file) void importFile(file)
        event.currentTarget.value = ''
      }} />
    <p id="xray-import-draft-hint" className="text-muted-foreground text-xs">{t('coreEditor.xrayFile.importHint')}</p>
    {busy && <p role="status">{t('coreEditor.xrayFile.checking')}</p>}
    {failed && <p role="alert" className="text-destructive text-xs">{t('coreEditor.xrayFile.rejected')}</p>}
  </div>
}
