import type { LucideIcon } from 'lucide-react'
import { ArrowDownToLine, ArrowUpFromLine, Braces, Globe, Link2, ListOrdered, Layers, Scale, Server, Waypoints, Webhook } from 'lucide-react'
import type { XrayCoreSection } from '../model/core-editor-sections'

export type XraySectionNavItem = {
  id: XrayCoreSection
  labelKey: string
  defaultLabel: string
  icon: LucideIcon
}

const sections = [
  { id: 'inbounds', labelKey: 'coreEditor.section.inbounds', defaultLabel: 'Inbounds', icon: ArrowDownToLine },
  { id: 'outbounds', labelKey: 'coreEditor.section.outbounds', defaultLabel: 'Outbounds', icon: ArrowUpFromLine },
  { id: 'chains', labelKey: 'coreEditor.section.chains', defaultLabel: 'Chains', icon: ListOrdered },
  { id: 'routing', labelKey: 'coreEditor.section.routing', defaultLabel: 'Routing', icon: Waypoints },
  { id: 'balancers', labelKey: 'coreEditor.section.balancers', defaultLabel: 'Balancers', icon: Scale },
  { id: 'dns', labelKey: 'coreEditor.section.dns', defaultLabel: 'DNS', icon: Globe },
  { id: 'bindings', labelKey: 'coreEditor.section.bindings', defaultLabel: 'Bindings', icon: Link2 },
  { id: 'presets', labelKey: 'coreEditor.section.presets', defaultLabel: 'Presets', icon: Layers },
  { id: 'api', labelKey: 'coreEditor.section.api', defaultLabel: 'API', icon: Webhook },
  { id: 'advanced', labelKey: 'coreEditor.presentation.json', defaultLabel: 'JSON', icon: Braces },
  { id: 'assignments', labelKey: 'coreEditor.blaze.assignments', defaultLabel: 'Assignments', icon: Server },
] as const satisfies readonly XraySectionNavItem[]

export const XRAY_CORE_SECTION_NAV = sections
export const BLAZE_CORE_SECTION_NAV = sections.filter(item =>
  item.id !== 'bindings' && item.id !== 'api')

export type BlazeCoreSection = typeof BLAZE_CORE_SECTION_NAV[number]['id']
