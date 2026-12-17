import type { CorePresetKind } from '@/entities/core-preset'
import { generateRealityKeyPair, generateRealityShortId } from '@/entities/core-config'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Textarea } from '@/shared/ui/textarea'
import { ArrowLeft } from 'lucide-react'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/shared/ui/alert-dialog'
import type { Preset, PresetDraftState, PresetTranslate, WorkspaceTranslate } from './xray-preset-workspace-state'

type MaterialFieldsProps = Pick<PresetDraftState, 'fields' | 'setFields'> & {
  busy: boolean
  canManage: boolean
  tx: WorkspaceTranslate
}

function RealityPresetFields({ fields, setFields, busy, canManage, tx }: MaterialFieldsProps) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" type="button" disabled={busy || !canManage} onClick={() => {
          const pair = generateRealityKeyPair()
          setFields(current => ({...current,private_key:pair.privateKey,public_key:pair.publicKey}))
        }}>{tx('generateKey')}</Button>
        <Button size="sm" variant="outline" type="button" disabled={busy || !canManage} onClick={() => {
          const shortId = generateRealityShortId()
          setFields(current => ({...current,short_ids:[current.short_ids?.trim(),shortId].filter(Boolean).join(', ')}))
        }}>{tx('generateShortId')}</Button>
      </div>
      <label className="block space-y-2 text-sm"><span>{tx('privateKey')}</span>
        <Input type="password" autoComplete="new-password" aria-label={tx('privateKeyInput')} value={fields.private_key ?? ''} disabled={busy || !canManage} onChange={e => setFields(v => ({...v,private_key:e.target.value}))}/>
      </label>
      <label className="block space-y-2 text-sm"><span>{tx('publicKey')}</span>
        <Input className="font-mono text-xs" aria-label={tx('publicKeyInput')} value={fields.public_key ?? ''} disabled={busy || !canManage} onChange={e => setFields(v => ({...v,public_key:e.target.value}))}/>
      </label>
      <label className="block space-y-2 text-sm"><span>{tx('shortIds')}</span>
        <Input aria-label={tx('shortIdsInput')} value={fields.short_ids ?? ''} disabled={busy || !canManage} onChange={e => setFields(v => ({...v,short_ids:e.target.value}))}/>
      </label>
      <details className="space-y-3 rounded-md border p-3">
        <summary className="cursor-pointer text-sm font-medium">{tx('mldsaExtra')}</summary>
        <label className="mt-3 block space-y-2 text-sm"><span>{tx('mldsaSeed')}</span>
          <Input type="password" autoComplete="new-password" aria-label={tx('mldsaSeed')} value={fields.mldsa65_seed ?? ''} disabled={busy || !canManage} onChange={e => setFields(v => ({...v,mldsa65_seed:e.target.value}))}/>
        </label>
        <label className="mt-3 block space-y-2 text-sm"><span>{tx('mldsaVerify')}</span>
          <Input aria-label={tx('mldsaVerify')} value={fields.mldsa65_verify ?? ''} disabled={busy || !canManage} onChange={e => setFields(v => ({...v,mldsa65_verify:e.target.value}))}/>
        </label>
      </details>
    </div>
  )
}

function VlessPresetFields({ fields, setFields, busy, canManage, tx }: MaterialFieldsProps) {
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">{tx('vlessHint')}</p>
      <label className="block space-y-2 text-sm"><span>{tx('vlessDecryption')}</span>
        <Input type="password" autoComplete="new-password" aria-label={tx('vlessDecryption')} value={fields.decryption??''} disabled={busy || !canManage} onChange={e => setFields(v => ({...v,decryption:e.target.value}))}/>
      </label>
      <label className="block space-y-2 text-sm"><span>{tx('vlessEncryption')}</span>
        <Textarea aria-label={tx('vlessEncryption')} className="font-mono text-xs" value={fields.encryption??''} disabled={busy || !canManage} onChange={e => setFields(v => ({...v,encryption:e.target.value}))}/>
      </label>
    </div>
  )
}

function RoutingPresetFields({ fields, setFields, busy, canManage, tx }: MaterialFieldsProps) {
  return (
    <label className="block space-y-2 text-sm"><span>{tx('routingJson')}</span>
      <Textarea rows={10} aria-label={tx('routingInput')} className="font-mono text-xs" value={fields.routing??''} disabled={busy || !canManage} onChange={e => setFields(v=>({...v,routing:e.target.value}))}/>
    </label>
  )
}

function XrayPresetMaterialFields({ kind, ...props }: MaterialFieldsProps & { kind: CorePresetKind }) {
  if (kind === 'reality') return <RealityPresetFields {...props} />
  if (kind === 'vless') return <VlessPresetFields {...props} />
  return <RoutingPresetFields {...props} />
}

type PresetEditorProps = MaterialFieldsProps & Pick<PresetDraftState, 'name' | 'setName'> & {
  kind: CorePresetKind
  selectedId: string
  t: PresetTranslate
  editingPreset?: Preset
  materialReady: boolean
  cancelEditor: () => void
  saveMaterial: () => void
}

export function XrayPresetEditor(props: PresetEditorProps) {
  const { kind, selectedId, t, tx, editingPreset, materialReady, name, setName, fields, setFields, canManage, busy, cancelEditor, saveMaterial } = props
  return (
    <div className="space-y-3">
      <Button variant="ghost" size="sm" disabled={busy} onClick={cancelEditor}><ArrowLeft className="size-4 rtl:rotate-180" />{selectedId ? tx('details') : tx('catalog')}</Button>
      <section className="min-w-0 space-y-4 rounded-lg border p-4" aria-label={tx('editorLabel')}>
        <div className="space-y-1">
          <h3 className="text-base font-semibold">{editingPreset ? t('nodes.presets.workspace.revisionHeading', { name: editingPreset.name }) : tx('createHeading')}</h3>
          {editingPreset && <p className="text-sm text-muted-foreground">{tx(kind === 'routing' ? 'routingRevisionWarning' : 'rotationWarning')}</p>}
        </div>
        <label className="block space-y-2 text-sm"><span>{tx('name')}</span>
          <Input aria-label={tx('newName')} value={name} maxLength={120} disabled={busy || !canManage} onChange={event => setName(event.target.value)} />
        </label>
        <XrayPresetMaterialFields {...{ kind, fields, setFields, busy, canManage, tx }} />
        <div className="flex flex-wrap items-center gap-2 border-t pt-3">
          {!selectedId ? <Button disabled={!canManage || !materialReady} onClick={saveMaterial}>{tx('create')}</Button> : <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="destructive" disabled={!canManage || !materialReady}>{tx('saveRevision')}</Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader><AlertDialogTitle>{tx('replaceTitle')}</AlertDialogTitle>
                <AlertDialogDescription>{t(kind === 'routing' ? 'nodes.presets.workspace.replaceRoutingDescription' : 'nodes.presets.workspace.replaceDescription', { name: editingPreset?.name ?? '' })}</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter><AlertDialogCancel>{tx('cancel')}</AlertDialogCancel><AlertDialogAction onClick={saveMaterial}>{tx('replaceConfirm')}</AlertDialogAction></AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>}
          <Button variant="outline" size="sm" disabled={busy} onClick={cancelEditor}>{tx('cancel')}</Button>
        </div>
      </section>
    </div>
  )
}
