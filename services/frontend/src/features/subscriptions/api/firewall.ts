import { $fetch } from '@/shared/api/http'
import type { DeviceEvent, DeviceEventSummary, FirewallEditor, FirewallScenario, MessageTemplate, PreviewResponse } from '../model/firewall-workspace-contract'

const endpoint = '/api/subscription-firewall'

export function readFirewall() {
  return $fetch.raw<FirewallEditor>(endpoint)
}

export function updateFirewall(payload: FirewallEditor, etag: string) {
  return $fetch.raw<FirewallEditor>(endpoint, { method: 'PUT', body: payload, headers: { 'If-Match': etag } })
}

export function previewFirewall(scenario: FirewallScenario, template: MessageTemplate) {
  return $fetch<PreviewResponse>(endpoint + '/preview/' + scenario, { method: 'POST', body: template })
}

export function listFirewallEvents() {
  return $fetch<DeviceEvent[]>(endpoint + '/device-events')
}

export function summarizeFirewallEvents() {
  return $fetch<DeviceEventSummary>(endpoint + '/device-events/summary')
}

export function retryFirewallEvents() {
  return $fetch<{ selected: number; delivered: number; failed?: number }>(endpoint + '/retry-device-events', { method: 'POST' })
}

export function requeueFirewallEvent(id: string) {
  return $fetch(endpoint + '/device-events/' + encodeURIComponent(id) + '/requeue', { method: 'POST' })
}
