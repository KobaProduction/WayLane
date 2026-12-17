
import { normalizeSettingsFromEditor } from '../../lib/outbound-editor-json'
import type { Outbound } from '@waylane/xray-config-kit'
import type { TFunction } from 'i18next'

export type PatchOutbound = (next: Outbound) => void
export type OutboundSettingsProps = { ob: Outbound; patchOutbound: PatchOutbound; t: TFunction }

/** Same item chrome as `OutboundStreamSettingsAccordion` / mux in `xray-outbounds-section`. */
export const OUTBOUND_SUBACCORDION_ITEM_CLASS = 'rounded-sm border px-4 [&_[data-state=closed]]:no-underline [&_[data-state=open]]:no-underline'

export function readSettings(ob: Outbound): Record<string, unknown> {
  return ((ob as { settings?: Record<string, unknown> }).settings ?? {}) as Record<string, unknown>
}

export function commitSettings(ob: Outbound, nextSettings: Record<string, unknown>, patchOutbound: PatchOutbound) {
  const normalized = normalizeSettingsFromEditor(ob.protocol, nextSettings)
  patchOutbound({ ...(ob as object), settings: normalized } as Outbound)
}
