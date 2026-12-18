import { CommandGroup, CommandItem, CommandSeparator } from '@/shared/ui/command'
import { selectCoreEditorHasActualChanges, useBlazeCommands, useCoreEditorStore, type WgCoreSection, type XrayCoreSection } from '@/features/core-editor'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { searchValue } from './command-model'

const xraySections: { id: XrayCoreSection; labelKey: string; defaultLabel: string }[] = [
  { id: 'inbounds', labelKey: 'coreEditor.section.inbounds', defaultLabel: 'Inbounds' },
  { id: 'outbounds', labelKey: 'coreEditor.section.outbounds', defaultLabel: 'Outbounds' },
  { id: 'routing', labelKey: 'coreEditor.section.routing', defaultLabel: 'Routing' },
  { id: 'balancers', labelKey: 'coreEditor.section.balancers', defaultLabel: 'Balancers' },
  { id: 'dns', labelKey: 'coreEditor.section.dns', defaultLabel: 'DNS' },
  { id: 'bindings', labelKey: 'coreEditor.section.bindings', defaultLabel: 'Bindings' },
  { id: 'api', labelKey: 'coreEditor.section.api', defaultLabel: 'API' },
  { id: 'advanced', labelKey: 'coreEditor.section.advanced', defaultLabel: 'Advanced (JSON)' },
]

const wgSections: { id: WgCoreSection; labelKey: string; defaultLabel: string }[] = [
  { id: 'inbounds', labelKey: 'coreEditor.section.inbounds', defaultLabel: 'Inbounds' },
  { id: 'advanced', labelKey: 'coreEditor.section.advanced', defaultLabel: 'Advanced (JSON)' },
]

const blazeSections = ['inbounds', 'outbounds', 'routing', 'dns', 'presets', 'advanced', 'assignments'] as const

export default function EditorCommandItems({ close }: { close: () => void }) {
  const { t } = useTranslation()
  const blaze = useBlazeCommands(state => state.current)
  const kind = useCoreEditorStore(s => s.kind)
  const setActiveSection = useCoreEditorStore(s => s.setActiveSection)
  const discardDraft = useCoreEditorStore(s => s.discardDraft)
  const hasActualChanges = useCoreEditorStore(selectCoreEditorHasActualChanges)
  const syncMonacoFromDraft = useCoreEditorStore(s => s.syncMonacoFromDraft)

  const coreSections = useMemo(() => (kind === 'wg' ? wgSections : xraySections), [kind])
  if (blaze) {
    return <>
      <CommandSeparator />
      <CommandGroup heading={t('coreEditor.command.sections', { defaultValue: 'Sections' })}>
        {blazeSections.filter(section => section !== 'assignments' || blaze.canReadNodes).map(section => {
          const label = t(section === 'assignments' ? 'coreEditor.blaze.assignments' : 'coreEditor.section.' + section)
          return <CommandItem key={section} value={searchValue(label, section, 'section')} disabled={blaze.blocked}
            onSelect={() => { blaze.select(section); close() }}>{label}</CommandItem>
        })}
      </CommandGroup>
      <CommandGroup heading={t('coreEditor.command.actions', { defaultValue: 'Actions' })}>
        <CommandItem value={searchValue(t('coreEditor.command.discard', { defaultValue: 'Discard unsaved changes' }), 'discard')}
          disabled={blaze.blocked || !blaze.canDiscard} onSelect={() => { blaze.discard(); close() }}>
          {t('coreEditor.command.discard', { defaultValue: 'Discard unsaved changes' })}
        </CommandItem>
      </CommandGroup>
    </>
  }

  return (
    <>
      <CommandSeparator />
      <CommandGroup heading={t('coreEditor.command.sections', { defaultValue: 'Sections' })}>
        {coreSections.map(section => {
          const label = t(section.labelKey, { defaultValue: section.defaultLabel })
          return (
            <CommandItem
              key={section.id}
              value={searchValue(label, section.defaultLabel, section.id, 'section')}
              onSelect={() => {
                setActiveSection(section.id)
                close()
              }}
            >
              {label}
            </CommandItem>
          )
        })}
      </CommandGroup>
      <CommandGroup heading={t('coreEditor.command.actions', { defaultValue: 'Actions' })}>
        <CommandItem
          value={searchValue(t('coreEditor.command.discard', { defaultValue: 'Discard unsaved changes' }), 'discard')}
          disabled={!hasActualChanges}
          onSelect={() => {
            discardDraft()
            close()
          }}
        >
          {t('coreEditor.command.discard', { defaultValue: 'Discard unsaved changes' })}
        </CommandItem>
        <CommandItem
          value={searchValue(t('coreEditor.command.syncJson', { defaultValue: 'Refresh JSON preview from draft' }), 'sync json preview')}
          onSelect={() => {
            syncMonacoFromDraft()
            close()
          }}
        >
          {t('coreEditor.command.syncJson', { defaultValue: 'Refresh JSON preview from draft' })}
        </CommandItem>
      </CommandGroup>
    </>
  )
}
