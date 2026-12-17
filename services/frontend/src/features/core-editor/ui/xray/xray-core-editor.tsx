import { XrayInboundTagSelectors } from '@/entities/core-config'
import { XrayAdvancedSection } from './xray-advanced-section'
import { XrayApiSection } from './xray-api-section'
import { XrayBalancersSection } from './xray-balancers-section'
import { XrayDnsSection } from './xray-dns-section'
import { XrayInboundsSection } from './xray-inbounds-section'
import { XrayPresetBindingsSection } from './xray-preset-bindings-section'
import { XrayOutboundsSection } from './xray-outbounds-section'
import { XrayRoutingSection } from './xray-routing-section'
import type { SectionHeaderAddPulse } from '../../model/use-section-header-add-pulse'
import { useCoreEditorStore } from '../../model/core-editor-store'
import type { XrayCoreSection } from '../../model/core-editor-store'

interface XrayCoreEditorProps {
  headerAddPulse?: SectionHeaderAddPulse
  headerAddEpoch?: number
  onPresetPendingChange?: (pending: boolean) => void
}

export function XrayCoreEditor({ headerAddPulse, headerAddEpoch, onPresetPendingChange }: XrayCoreEditorProps) {
  const section = useCoreEditorStore(s => s.activeSection) as XrayCoreSection
  const fallbacks = useCoreEditorStore(s => s.fallbacksInboundTags)
  const excludes = useCoreEditorStore(s => s.excludeInboundTags)
  const setFallbacks = useCoreEditorStore(s => s.setFallbacksInboundTags)
  const setExcludes = useCoreEditorStore(s => s.setExcludeInboundTags)
  const profile = useCoreEditorStore(s => s.xrayProfile)
  const inboundTags = profile?.inbounds.flatMap(i => (i.tag != null ? [i.tag] : [])) ?? []

  return (
    <div className="space-y-8">
      {section === 'inbounds' && <XrayInboundsSection headerAddPulse={headerAddPulse} headerAddEpoch={headerAddEpoch} />}
      {section === 'outbounds' && <XrayOutboundsSection headerAddPulse={headerAddPulse} headerAddEpoch={headerAddEpoch} />}
      {section === 'routing' && <XrayRoutingSection headerAddPulse={headerAddPulse} headerAddEpoch={headerAddEpoch} />}
      {section === 'balancers' && <XrayBalancersSection headerAddPulse={headerAddPulse} headerAddEpoch={headerAddEpoch} />}
      {section === 'dns' && <XrayDnsSection headerAddPulse={headerAddPulse} headerAddEpoch={headerAddEpoch} />}
      {section === 'presets' && <XrayPresetBindingsSection onPendingChange={onPresetPendingChange} />}
      {section === 'bindings' && <XrayInboundTagSelectors inboundTags={inboundTags} fallbackTags={fallbacks} excludedTags={excludes} onFallbackChange={setFallbacks} onExcludedChange={setExcludes} />}
      {section === 'api' && <XrayApiSection />}
      {section === 'advanced' && <XrayAdvancedSection />}
    </div>
  )
}
