import { XrayInboundTagSelectors } from '@/entities/core-config'
import { XrayApiSection } from './xray-api-section'
import { XrayBalancersSection } from './xray-balancers-section'
import { XrayChainsSection } from './xray-chains-section'
import { XrayDnsSection } from './xray-dns-section'
import { XrayInboundsSection } from './xray-inbounds-section'
import { XrayPresetBindingsSection } from './xray-preset-bindings-section'
import { XrayOutboundsSection } from './xray-outbounds-section'
import { XrayRoutingSection } from './xray-routing-section'
import type { EditorPanels } from '../shell/core-editor-workspace'
import { useCoreEditorStore } from '../../model/core-editor-store'

function NumericBindings() {
  const fallbacks = useCoreEditorStore(s => s.fallbacksInboundTags)
  const excludes = useCoreEditorStore(s => s.excludeInboundTags)
  const setFallbacks = useCoreEditorStore(s => s.setFallbacksInboundTags)
  const setExcludes = useCoreEditorStore(s => s.setExcludeInboundTags)
  const profile = useCoreEditorStore(s => s.xrayProfile)
  const inboundTags = profile?.inbounds.flatMap(i => i.tag != null ? [i.tag] : []) ?? []
  return <XrayInboundTagSelectors inboundTags={inboundTags} fallbackTags={fallbacks} excludedTags={excludes}
    onFallbackChange={setFallbacks} onExcludedChange={setExcludes} />
}

export function numericPanels(onPresetPendingChange: (pending: boolean) => void): EditorPanels {
  return {
    inbounds: <XrayInboundsSection />,
    outbounds: <XrayOutboundsSection />,
    chains: <XrayChainsSection />,
    routing: <XrayRoutingSection />,
    balancers: <XrayBalancersSection />,
    dns: <XrayDnsSection />,
    bindings: <NumericBindings />,
    presets: <XrayPresetBindingsSection onPendingChange={onPresetPendingChange} />,
    api: <XrayApiSection />,
  }
}
