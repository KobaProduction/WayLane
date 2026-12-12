import { BLAZE_CORE_SECTION_NAV, WG_CORE_SECTION_NAV, XRAY_CORE_SECTION_NAV } from './core-section-nav'

/** One editor, multiple native engines. This is UI capability metadata, not
 * a protocol converter. Native wire formats and validators belong to adapters. */
export const CORE_EDITOR_ENGINE_MANIFEST = {
  xray: {
    label: 'Xray',
    userDocumentFormat: 'json',
    nativeConfigFormat: 'json',
    jsonShape: 'object',
    rawEditing: 'full-document',
    presetBinding: 'typed',
    sections: XRAY_CORE_SECTION_NAV,
  },
  wg: {
    label: 'WireGuard / AmneziaWG',
    userDocumentFormat: 'json',
    nativeConfigFormat: 'wireguard',
    jsonShape: 'object',
    rawEditing: 'full-document',
    presetBinding: 'not-yet-connected',
    sections: WG_CORE_SECTION_NAV,
  },
  blazecore: {
    label: 'BlazeCore',
    userDocumentFormat: 'json',
    nativeConfigFormat: 'yaml-compatible-json',
    jsonShape: 'array',
    // Advanced supports fragment authoring plus guarded write-only editing
    // of existing native fields; full plaintext round-trip is prohibited.
    rawEditing: 'guarded-document-and-fragments',
    presetBinding: 'typed-protected',
    sections: BLAZE_CORE_SECTION_NAV,
  },
} as const

export type CoreEditorEngineId = keyof typeof CORE_EDITOR_ENGINE_MANIFEST
export type CoreEditorJsonShape = 'object' | 'array'

/** The product standard is JSON + visual forms. A native dialect is only an
 * adapter concern and must not determine which layout the operator sees. */
export function editorEngineContract(engine: CoreEditorEngineId) {
  return CORE_EDITOR_ENGINE_MANIFEST[engine]
}
