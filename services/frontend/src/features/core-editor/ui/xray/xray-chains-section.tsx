import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { PathTable } from '../shared/path-table'
import { SectionAddButton } from '../shared/section-add-button'
import type { Outbound } from '@waylane/xray-config-kit'
import { Button } from '@/shared/ui/button'
import { chainLinks, chainSources, chainTargets, changeChain, type XrayChain } from '../../lib/xray-chains'
import { useCoreEditorStore } from '../../model/core-editor-store'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import { CoreEditorSelect, coreEditorOptions } from '../shared/core-editor-select'
import { updateOutbounds } from './outbound-profile-list'

type Selection = { link: XrayChain; remove?: boolean }

function ChainDialog({ selection, outbounds, close }: {
  selection: Selection; outbounds: Outbound[]; close: () => void
}) {
  const { t } = useTranslation()
  const update = useCoreEditorStore(s => s.updateXrayProfile)
  const { link, remove } = selection
  const [draft, setDraft] = useState(link)
  const targets = chainTargets(outbounds, draft.source)
  const valid = remove || (draft.source && draft.target !== link.target && targets.includes(draft.target))
  function submit() {
    if (!valid) return
    update(profile => updateOutbounds(profile, current => changeChain(current, draft, remove)))
    close()
  }
  return <CoreEditorFormDialog isDialogOpen onOpenChange={open => { if (!open) close() }} size="md"
    title={t(remove ? 'coreEditor.blaze.removeChain' : 'coreEditor.blaze.path_chains')}
    description={t('coreEditor.sectionDesc.chains')} initialData={link} getCurrentData={() => draft}
    footerExtra={<Button disabled={!valid} variant={remove ? 'destructive' : 'default'} onClick={submit}>
      {t(remove ? 'delete' : 'coreEditor.blaze.draftStage')}
    </Button>}>
    {remove ? <p dir="ltr">{link.source} → {link.target}</p> : <>
      <CoreEditorSelect label={t('coreEditor.blaze.chainSource')} value={draft.source}
        disabled={!!link.source} options={coreEditorOptions(link.source ? [link.source] : chainSources(outbounds))}
        onValueChange={source => setDraft({ ...draft, source, target: '' })} />
      <CoreEditorSelect label={t('coreEditor.outbound.proxy.tag')} value={draft.target}
        disabled={!draft.source} options={coreEditorOptions(targets)}
        onValueChange={target => setDraft({ ...draft, target })} />
    </>}
  </CoreEditorFormDialog>
}

export function XrayChainsSection() {
  const { t } = useTranslation()
  const outbounds = useCoreEditorStore(s => s.xrayProfile?.outbounds) ?? []
  const [selection, select] = useState<Selection | null>(null)
  const links = chainLinks(outbounds)
  const canAdd = chainSources(outbounds).some(tag => chainTargets(outbounds, tag).length > 0)
  return <section className="space-y-3 text-sm">
    <PathTable section="chains" data={links} getRowId={link => JSON.stringify([link.source, !!link.legacy])}
      describe={link => ({ name: link.source, members: [link.source, link.target], detail: link.legacy ? 'proxySettings' : undefined })}
      toolbarActions={<SectionAddButton label="coreEditor.blaze.add_chains" disabled={!canAdd}
        onClick={() => select({ link: { source: '', target: '' } })} />}
      emptyLabel={t(canAdd ? 'coreEditor.blaze.chainsEmpty' : 'coreEditor.blaze.chainNeedsOutbounds')}
      onRowClick={link => select({ link })} onRemoveRow={index => select({ link: links[index], remove: true })} />
    {selection && <ChainDialog selection={selection} outbounds={outbounds} close={() => select(null)} />}
  </section>
}
