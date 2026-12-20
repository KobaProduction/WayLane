import { CommandGroup, CommandItem, CommandSeparator } from '@/shared/ui/command'
import { useEditorCommands } from '@/features/core-editor'
import { useTranslation } from 'react-i18next'
import { searchValue } from './command-model'

export default function EditorCommandItems({ close }: { close: () => void }) {
  const { t } = useTranslation()
  const commands = useEditorCommands()
  if (!commands) return null
  return <>
    <CommandSeparator />
    <CommandGroup heading={t('coreEditor.command.sections')}>
      {commands.sections.map(({ id, labelKey, defaultLabel }) => {
        const label = t(labelKey, { defaultValue: defaultLabel })
        return <CommandItem key={id} disabled={commands.blocked} value={searchValue(label, defaultLabel, id, 'section')}
          onSelect={() => { commands.select(id); close() }}>{label}</CommandItem>
      })}
    </CommandGroup>
    <CommandGroup heading={t('coreEditor.command.actions')}>
      <CommandItem value={searchValue(t('coreEditor.command.discard'), 'discard')} disabled={!commands.discard}
        onSelect={() => { commands.discard?.(); close() }}>{t('coreEditor.command.discard')}</CommandItem>
      {commands.syncJson && <CommandItem disabled={commands.blocked}
        value={searchValue(t('coreEditor.command.syncJson'), 'sync json preview')}
        onSelect={() => { commands.syncJson?.(); close() }}>{t('coreEditor.command.syncJson')}</CommandItem>}
    </CommandGroup>
  </>
}
