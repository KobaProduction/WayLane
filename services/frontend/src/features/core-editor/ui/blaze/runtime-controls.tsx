import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { $fetch } from '@/shared/api/http'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import { parseSeconds, readRuntimeControls, type ReloadGrace, type ReloadGraceChange, type RuntimeControls } from '../../model/blaze/runtime-controls'

type Props = {
  url: string; revision: number; disabled: boolean; blockOpen: boolean; preview: unknown
  stage: (change: ReloadGraceChange) => Promise<boolean>; onPending: (pending: boolean) => void
}

function useControls(url: string, revision: number, preview: unknown) {
  const [base, setBase] = useState<RuntimeControls | null | undefined>(undefined)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (preview != null) return
    let current = true
    setBase(undefined)
    $fetch<unknown>(url + '/editor-controls', { retry: 0 })
      .then(data => { if (current) setBase(readRuntimeControls(data, revision)) })
      .catch(() => { if (current) setBase(null) })
    return () => { current = false }
  }, [url, revision, preview, attempt])
  return { controls: preview == null ? base : readRuntimeControls(preview, revision), retry: () => setAttempt(n => n + 1) }
}

function CertificateNames({ controls }: { controls: RuntimeControls }) {
  const { t } = useTranslation()
  const { certificate_names: names, other_certificates: other } = controls
  return <section className="space-y-2" aria-label={t('coreEditor.blaze.certNamesTitle')}>
    <h4 className="font-medium">{t('coreEditor.blaze.certNamesTitle')}</h4>
    <p className="text-sm text-muted-foreground">{t('coreEditor.blaze.certNamesHint')}</p>
    {names.length > 0 && <ul className="list-inside list-disc break-all">{names.map(name => <li key={name}>{name}</li>)}</ul>}
    {other > 0 && <p>{t('coreEditor.blaze.certNamesHidden', { count: other })}</p>}
    {!other && !names.length && <p>{t('coreEditor.blaze.certNamesEmpty')}</p>}
  </section>
}

type EditProps = Pick<Props, 'disabled' | 'blockOpen' | 'stage' | 'onPending'> & { grace: Exclude<ReloadGrace, { mode: 'unsupported' }> }

function GraceEditor({ grace, disabled, blockOpen, stage, onPending }: EditProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState('')
  const [pending, setPending] = useState(false)
  const seconds = parseSeconds(value)
  useEffect(() => {
    if (!open) return
    onPending(true)
    return () => onPending(false)
  }, [open, onPending])
  const toggle = (show: boolean) => {
    if (show) setValue(String(grace.seconds))
    setOpen(show)
  }
  const submit = async (target: number | null) => {
    if (disabled || pending) return
    setPending(true)
    try { if (await stage({ operation: 'reload_grace', seconds: target })) toggle(false) }
    finally { setPending(false) }
  }
  return <>
    <p>{t(grace.mode === 'default' ? 'coreEditor.blaze.graceDefault' : 'coreEditor.blaze.graceExplicit', { value: grace.seconds })}</p>
    <Button type="button" variant="outline" disabled={disabled || blockOpen} onClick={() => toggle(true)}>{t('coreEditor.blaze.graceEdit')}</Button>
    <CoreEditorFormDialog isDialogOpen={open} onOpenChange={show => { if (!pending) toggle(show) }}
      initialData={String(grace.seconds)} getCurrentData={() => value}
      title={t('coreEditor.blaze.graceTitle')} description={t('coreEditor.blaze.graceHint')} showDescription
      footerExtra={<Button type="button" disabled={disabled || pending || seconds === undefined || (grace.mode === 'explicit' && seconds === grace.seconds)}
        onClick={() => { if (seconds !== undefined) void submit(seconds) }}>{t('coreEditor.blaze.graceStage')}</Button>}>
      <label className="grid gap-2">{t('coreEditor.blaze.graceSeconds')}
        <Input type="text" inputMode="numeric" value={value} aria-invalid={seconds === undefined}
          disabled={pending || disabled} onChange={event => setValue(event.target.value)} />
      </label>
      {seconds === undefined && <p role="alert">{t('coreEditor.blaze.graceRange')}</p>}
      <Button type="button" variant="outline" disabled={disabled || pending || grace.mode !== 'explicit'}
        onClick={() => void submit(null)}>{t('coreEditor.blaze.graceReset')}</Button>
    </CoreEditorFormDialog>
  </>
}

export function BlazeRuntimeControls(props: Props) {
  const { t } = useTranslation()
  const { controls, retry } = useControls(props.url, props.revision, props.preview)
  return <section className="space-y-3 rounded-md border p-4" aria-label={t('coreEditor.blaze.graceTitle')}>
    <h3 className="font-semibold">{t('coreEditor.blaze.graceTitle')}</h3>
    {controls === undefined && <p role="status">{t('coreEditor.blaze.pageLoading')}</p>}
    {controls === null && <div role="alert">{t('coreEditor.blaze.graceUnavailable')} {' '}
      {props.preview == null && <Button type="button" variant="outline" onClick={retry}>{t('coreEditor.blaze.pageRetry')}</Button>}</div>}
    {controls && <>
      {controls.reload_grace.mode === 'unsupported' ? <p>{t('coreEditor.blaze.graceUnavailable')}</p>
        : <GraceEditor {...props} grace={controls.reload_grace} />}
      <CertificateNames controls={controls} />
    </>}
  </section>
}
