import PageHeader from '@/shared/ui/page-header'
import type { CoreEditorSectionDefinition } from '../../lib/core-editor-adapters'
import type { CoreEditorSession } from '../../lib/core-editor-session'

type SectionLabels = Partial<Record<CoreEditorSectionDefinition['id'], string>>

const descriptions: SectionLabels = {
  inbounds: 'coreEditor.blaze.inboundsHint',
  outbounds: 'coreEditor.blaze.outboundsHint',
  routing: 'coreEditor.blaze.routingHint',
  dns: 'coreEditor.blaze.nativeDnsDescription',
  presets: 'coreEditor.blaze.presetsHint',
  advanced: 'coreEditor.blaze.advancedHint',
}

export function EditorSectionHeader({ section, engine }: {
  section: CoreEditorSectionDefinition
  engine: CoreEditorSession['engine']
}) {
  const { id, labelKey } = section
  const description = id === 'assignments' ? 'coreEditor.blaze.assignmentsHint'
    : engine === 'blazecore' ? descriptions[id] : 'coreEditor.sectionDesc.' + id
  return <PageHeader title={labelKey} description={description}
    className="flex-wrap gap-x-3 gap-y-2 py-2 sm:gap-3 sm:py-3" />
}
