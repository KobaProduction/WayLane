import { useLayoutEffect } from 'react'
import { create } from 'zustand'
import type { CoreEditorSectionDefinition } from '../lib/core-editor-adapters'
import type { CoreEditorSession } from '../lib/core-editor-session'

export type EditorNavigation = {
  active: CoreEditorSectionDefinition['id']
  select: (id: CoreEditorSectionDefinition['id']) => void
  blocked: boolean
  syncJson?: () => void
}

type Commands = EditorNavigation & {
  sections: readonly CoreEditorSectionDefinition[]
  discard?: () => void
}

const editorCommands = create<{ current: Commands | null }>(() => ({ current: null }))

export function useEditorCommands() {
  return editorCommands(state => state.current)
}

export function usePublishEditorCommands(navigation: EditorNavigation, sections: Commands['sections'], session: CoreEditorSession) {
  useLayoutEffect(() => {
    const discard = session.dirty && !navigation.blocked ? session.onDiscard : undefined
    editorCommands.setState({ current: { ...navigation, sections, discard } })
    return () => { editorCommands.setState({ current: null }) }
  }, [navigation, sections, session])
}
