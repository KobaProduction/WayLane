import { XrayInboundTagSelectors } from '@/entities/core-config'
import { XrayAdvancedSection } from './xray-advanced-section'
import { XrayApiSection } from './xray-api-section'
import { XrayBalancersSection } from './xray-balancers-section'
import { XrayDnsSection } from './xray-dns-section'
import { XrayInboundsSection } from './xray-inbounds-section'
import { XrayPresetBindingsSection } from './xray-preset-bindings-section'
import { XrayOutboundsSection } from './xray-outbounds-section'
import { XrayRoutingSection } from './xray-routing-section'
import { useCoreEditorStore, type XrayCoreSection } from '../../model/core-editor-store'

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

const sections = {
  inbounds: XrayInboundsSection,
  outbounds: XrayOutboundsSection,
  routing: XrayRoutingSection,
  balancers: XrayBalancersSection,
  dns: XrayDnsSection,
  bindings: NumericBindings,
  api: XrayApiSection,
  advanced: XrayAdvancedSection,
}

export function NumericSection({ active, onPresetPendingChange }: {
  active: XrayCoreSection
  onPresetPendingChange: (pending: boolean) => void
}) {
  if (active === 'assignments') return null
  if (active === 'presets') return <XrayPresetBindingsSection onPendingChange={onPresetPendingChange} />
  const Section = sections[active]
  return <Section />
}
