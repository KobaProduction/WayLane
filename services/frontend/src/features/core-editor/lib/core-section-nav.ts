import type { LucideIcon } from 'lucide-react'
import { ArrowDownToLine, ArrowUpFromLine, Braces, Globe, Link2, Layers, Scale, Server, Waypoints, Webhook } from 'lucide-react'
import type { WgCoreSection, XrayCoreSection } from '../model/core-editor-sections'

export type XraySectionNavItem = {
  id: XrayCoreSection
  labelKey: string
  defaultLabel: string
  icon: LucideIcon
}

export type WgSectionNavItem = {
  id: WgCoreSection
  labelKey: string
  defaultLabel: string
  icon: LucideIcon
}

export const XRAY_CORE_SECTION_NAV: XraySectionNavItem[] = [
  { id: 'inbounds', labelKey: 'coreEditor.section.inbounds', defaultLabel: 'Inbounds', icon: ArrowDownToLine },
  { id: 'outbounds', labelKey: 'coreEditor.section.outbounds', defaultLabel: 'Outbounds', icon: ArrowUpFromLine },
  { id: 'routing', labelKey: 'coreEditor.section.routing', defaultLabel: 'Routing', icon: Waypoints },
  { id: 'balancers', labelKey: 'coreEditor.section.balancers', defaultLabel: 'Balancers', icon: Scale },
  { id: 'dns', labelKey: 'coreEditor.section.dns', defaultLabel: 'DNS', icon: Globe },
  { id: 'bindings', labelKey: 'coreEditor.section.bindings', defaultLabel: 'Bindings', icon: Link2 },
  { id: 'presets', labelKey: 'coreEditor.section.presets', defaultLabel: 'Presets', icon: Layers },
  { id: 'api', labelKey: 'coreEditor.section.api', defaultLabel: 'API', icon: Webhook },
  { id: 'assignments', labelKey: 'coreEditor.blaze.assignments', defaultLabel: 'Assignments', icon: Server },
  { id: 'advanced', labelKey: 'coreEditor.section.advanced', defaultLabel: 'Advanced', icon: Braces },
]

export const WG_CORE_SECTION_NAV: WgSectionNavItem[] = [
  { id: 'inbounds', labelKey: 'coreEditor.section.inbounds', defaultLabel: 'Inbounds', icon: ArrowDownToLine },
  { id: 'advanced', labelKey: 'coreEditor.section.advanced', defaultLabel: 'Advanced', icon: Braces },
]


/** BlazeCore uses the common Core Editor navigation vocabulary.
 * Engine-specific sections stay data-adapted, never Xray-JSON disguised as native. */
export const BLAZE_CORE_SECTION_NAV = [
  { id: 'inbounds', labelKey: 'coreEditor.section.inbounds', defaultLabel: 'Inbounds', icon: ArrowDownToLine },
  { id: 'outbounds', labelKey: 'coreEditor.section.outbounds', defaultLabel: 'Outbounds', icon: ArrowUpFromLine },
  { id: 'routing', labelKey: 'coreEditor.section.routing', defaultLabel: 'Routing', icon: Waypoints },
  { id: 'dns', labelKey: 'coreEditor.section.dns', defaultLabel: 'DNS', icon: Globe },
  { id: 'presets', labelKey: 'coreEditor.section.presets', defaultLabel: 'Presets', icon: Layers },
  { id: 'advanced', labelKey: 'coreEditor.section.advanced', defaultLabel: 'Advanced', icon: Braces },
  { id: 'assignments', labelKey: 'coreEditor.blaze.assignments', defaultLabel: 'Assignments', icon: Server },
] as const

export type BlazeCoreSection = typeof BLAZE_CORE_SECTION_NAV[number]['id']
