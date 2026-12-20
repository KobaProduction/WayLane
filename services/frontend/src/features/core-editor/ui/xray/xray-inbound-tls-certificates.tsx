import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { FormLabel } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Tabs, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import { Textarea } from '@/shared/ui/textarea'
import { Plus, Trash2 } from 'lucide-react'
import type { TFunction } from 'i18next'
import { Link } from 'react-router'
import type { TlsCertificateDraft } from '../../lib/xray-inbound-tls-certificates'
import type { CoreTlsResource } from '../../model/use-core-tls-resource-catalog'
import { CoreTlsResourceList } from '../shared/core-tls-resource-catalog'

export type TlsCertificateSettingsModel = {
  t: TFunction
  tlsCatalog: { resources: readonly CoreTlsResource[]; loading: boolean; error: boolean }
  tlsCertificates: readonly TlsCertificateDraft[]
  setTlsCertificates: (drafts: TlsCertificateDraft[]) => void
}

type CertificateSettingsProps = { model: TlsCertificateSettingsModel }

function InboundTlsResourceCatalog({ model }: CertificateSettingsProps) {
  const { t, tlsCatalog } = model
  return (
    <div className="space-y-2 rounded-md border p-3">
    <h5 className="text-sm font-medium">{t('coreEditor.tlsResources.title')}</h5>
    <p className="text-xs text-muted-foreground">{t('coreEditor.tlsResources.xrayHint')}</p>
    {tlsCatalog.loading && <p role="status" className="text-xs text-muted-foreground">{t('coreEditor.tlsResources.loading')}</p>}
    {tlsCatalog.error && <p role="alert" className="text-xs text-destructive">{t('coreEditor.tlsResources.failed')}</p>}
    {!tlsCatalog.loading && !tlsCatalog.error && tlsCatalog.resources.length === 0 &&
      <p role="status" className="text-xs text-muted-foreground">{t('coreEditor.tlsResources.empty')}</p>}
    {tlsCatalog.resources.length > 0 && <CoreTlsResourceList resources={tlsCatalog.resources}
      actionLabel={t('coreEditor.tlsResources.use')}
      actionDisabled={resource => model.tlsCertificates.some(cert => cert.presetId === resource.id)}
      onAction={resource => model.setTlsCertificates([...model.tlsCertificates,
        { ...EMPTY_INBOUND_TLS_CERTIFICATE, mode: 'preset', presetId: resource.id }])}
    />}
    <Link to="/tls-presets" className="text-xs text-primary hover:underline">
      {t('coreEditor.tlsResources.manageXray')}
    </Link>
  </div>
  )
}

const EMPTY_INBOUND_TLS_CERTIFICATE: TlsCertificateDraft = {
  mode: 'path', certificateFile: '', keyFile: '', certificate: '', key: '', ocspStapling: '', serveOnNode: false,
}

type CertificateValueInputProps = {
  label: string
  placeholder: string
  value: string
  onCommit: (value: string) => void
  content?: boolean
}

function CertificateValueInput({ label, placeholder, value, onCommit, content }: CertificateValueInputProps) {
  const update = (next: string) => { if (next !== value) onCommit(next) }
  return (
    <div className="space-y-1">
      <FormLabel className="text-muted-foreground text-[11px] font-medium">{label}</FormLabel>
      {content ? (
        <Textarea dir="ltr" rows={5} className="text-xs" placeholder={placeholder} defaultValue={value} onBlur={event => update(event.target.value)} />
      ) : (
        <Input dir="ltr" className="text-xs" placeholder={placeholder} defaultValue={value} onBlur={event => update(event.target.value)} />
      )}
    </div>
  )
}

type InboundTlsCertificateRowProps = CertificateSettingsProps & { cert: TlsCertificateDraft; index: number }

function InboundTlsCertificateTextFields({ model, cert, index }: InboundTlsCertificateRowProps) {
  const { t } = model
  const patch = (field: keyof TlsCertificateDraft) => (value: string) => updateInboundTlsCertificate(model, index, { [field]: value })
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      {cert.mode === 'path' ? (
        <>
          <CertificateValueInput
            label={t('coreEditor.inbound.tlsCertificates.certificateFile', { defaultValue: 'Certificate file' })}
            placeholder="/path/fullchain.pem" value={cert.certificateFile} onCommit={patch('certificateFile')}
          />
          <CertificateValueInput
            label={t('coreEditor.inbound.tlsCertificates.keyFile', { defaultValue: 'Key file' })}
            placeholder="/path/key.pem" value={cert.keyFile} onCommit={patch('keyFile')}
          />
        </>
      ) : (
        <>
          <CertificateValueInput content
            label={t('coreEditor.inbound.tlsCertificates.certificateContent', { defaultValue: 'Certificate content' })}
            placeholder="-----BEGIN CERTIFICATE-----" value={cert.certificate} onCommit={patch('certificate')}
          />
          <CertificateValueInput content
            label={t('coreEditor.inbound.tlsCertificates.keyContent', { defaultValue: 'Key content' })}
            placeholder="-----BEGIN PRIVATE KEY-----" value={cert.key} onCommit={patch('key')}
          />
        </>
      )}
      <div className="space-y-1 sm:col-span-2">
        <FormLabel className="text-muted-foreground text-[11px] font-medium">
          {t('coreEditor.inbound.tlsCertificates.ocspStapling', { defaultValue: 'OCSP stapling' })}
        </FormLabel>
        <Input dir="ltr" className="h-9 w-full text-xs" type="number" inputMode="numeric" placeholder="3600"
          defaultValue={cert.ocspStapling} onBlur={event => {
            if (event.target.value !== cert.ocspStapling) patch('ocspStapling')(event.target.value)
          }}
        />
      </div>
    </div>
  )
}

function updateInboundTlsCertificate(model: TlsCertificateSettingsModel, index: number, patch: Partial<TlsCertificateDraft>): void {
  const next = [...model.tlsCertificates]
  next[index] = { ...next[index], ...patch }
  model.setTlsCertificates(next)
}

function InboundTlsCertificateRow({ model, cert, index }: InboundTlsCertificateRowProps) {
  const { t, tlsCertificates, setTlsCertificates } = model
  const preset = model.tlsCatalog.resources.find(resource => resource.id === cert.presetId)
  const checkboxId = `inbound-tls-cert-serve-on-node-${index}`
  return (
    <div className="space-y-2 rounded-md border p-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground text-xs font-medium">
          {t('coreEditor.inbound.tlsCertificates.certIndex', { index: index + 1, defaultValue: `Certificate #${index + 1}` })}
        </span>
        <Button type="button" variant="ghost" size="icon"
          className="size-9 shrink-0 border-red-500/20 transition-colors hover:border-red-500 hover:bg-red-50 dark:hover:bg-red-950/20"
          onClick={() => setTlsCertificates(tlsCertificates.filter((_, current) => current !== index))}
        >
          <Trash2 className="text-red-500" />
        </Button>
      </div>
      {cert.mode === 'preset' ? (
        <p className="text-sm font-medium">{preset ? `${preset.name} · v${preset.revision}` : cert.presetId}</p>
      ) : <>
      <Tabs value={cert.mode} onValueChange={value => {
        const mode = value === 'content' ? 'content' : 'path'
        if (mode !== cert.mode) updateInboundTlsCertificate(model, index, { mode })
      }}>
        <TabsList className="grid w-full grid-cols-2">
          <TabsTrigger value="path">{t('coreEditor.inbound.tlsCertificates.filePathTab', { defaultValue: 'File path' })}</TabsTrigger>
          <TabsTrigger value="content">{t('coreEditor.inbound.tlsCertificates.fileContentTab', { defaultValue: 'File content' })}</TabsTrigger>
        </TabsList>
      </Tabs>
      <div className="flex items-start gap-2 rounded-md border border-dashed px-2 py-2">
        <Checkbox id={checkboxId} checked={cert.serveOnNode}
          onCheckedChange={checked => updateInboundTlsCertificate(model, index, { serveOnNode: checked === true })}
        />
        <div className="grid gap-0.5 leading-tight">
          <label htmlFor={checkboxId} className="cursor-pointer text-xs font-medium">
            {t('coreEditor.inbound.tlsCertificateServeOnNode', { defaultValue: 'Serve on node' })}
          </label>
          <p className="text-muted-foreground text-[11px]">
            {t('coreEditor.inbound.tlsCertificateServeOnNodeHint', {
              defaultValue: 'Certificate files are only used on the node; the server will not read them for SNI.',
            })}
          </p>
        </div>
      </div>
      <InboundTlsCertificateTextFields model={model} cert={cert} index={index} />
      </>}
    </div>
  )
}

export function InboundTlsCertificateSettings({ model }: CertificateSettingsProps) {
  const { t, setTlsCertificates, tlsCertificates } = model
  return (
    <div className="space-y-2 sm:col-span-2">
      <InboundTlsResourceCatalog model={model} />
      <div className="flex items-center justify-between">
        <FormLabel className="text-xs font-medium">{t('coreEditor.inbound.tlsCertificates.sectionLabel', { defaultValue: 'Certificates' })}</FormLabel>
        <Button type="button" variant="outline" size="icon" className="size-7"
          onClick={() => setTlsCertificates([...tlsCertificates, { ...EMPTY_INBOUND_TLS_CERTIFICATE }])}
        >
          <Plus className="size-4" />
        </Button>
      </div>
      {tlsCertificates.length === 0 ? (
        <div className="text-muted-foreground rounded-md border border-dashed px-3 py-2 text-xs">
          {t('coreEditor.inbound.tlsCertificates.emptyHint', { defaultValue: 'No certificates yet. Click + to add one.' })}
        </div>
      ) : (
        <div className="space-y-2">
          {tlsCertificates.map((cert, index) => <InboundTlsCertificateRow key={`tls-cert-${index}`} model={model} cert={cert} index={index} />)}
        </div>
      )}
    </div>
  )
}
