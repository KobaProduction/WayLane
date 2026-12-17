
import { toast } from 'sonner'
import type { Outbound } from '@waylane/xray-config-kit'
import type { UseFormReturn } from 'react-hook-form'
import { flattenOutboundSettings } from '../../lib/outbound-editor-json'
import { wireguardOutboundIssueMessage, wireguardOutboundSettingsIssues } from '../../lib/wireguard-outbound-settings'
import { K_TAG, PROXY_ENDPOINT_PROTOCOLS, vlessReverseTagFromSettings, hasVlessReverseSettings } from './outbound-section-values'

type OutboundRequiredIssue = { field: string; message: string }
export type OutboundText = (key: string, opts?: Record<string, unknown>) => string

function addIssue(issues: OutboundRequiredIssue[], t: OutboundText, field: string, key: string, defaultValue: string) {
  issues.push({ field, message: t('coreEditor.outbound.validation.' + key, { defaultValue }) })
}

function validOutboundPort(raw: unknown) {
  if (raw === undefined || raw === '') return false
  const port = typeof raw === 'number' ? raw : Number(raw)
  return Number.isFinite(port) && Number.isInteger(port) && port >= 1 && port <= 65535
}

function addServerIssues(issues: OutboundRequiredIssue[], p: string, settings: Record<string, unknown>, t: OutboundText) {
  if (p === 'vless' && hasVlessReverseSettings(settings)) {
    if (!vlessReverseTagFromSettings(settings)) addIssue(issues, t, 'reverse', 'reverseTagRequired', 'Reverse outbound tag is required.')
    return
  }
  if (!String(settings.address ?? '').trim()) addIssue(issues, t, 'address', 'addressRequired', 'Server address is required.')
  if (!validOutboundPort(settings.port)) addIssue(issues, t, 'port', 'portInvalid', 'Enter a valid port (1–65535).')
  addCredentialIssues(issues, p, settings, t)
}

function addCredentialIssues(issues: OutboundRequiredIssue[], p: string, settings: Record<string, unknown>, t: OutboundText) {
  if ((p === 'vless' || p === 'vmess') && !String(settings.id ?? '').trim()) addIssue(issues, t, 'id', 'uuidRequired', 'UUID is required.')
  if ((p === 'trojan' || p === 'shadowsocks') && !String(settings.password ?? '').trim()) addIssue(issues, t, 'password', 'passwordRequired', 'Password is required.')
  if (p === 'shadowsocks' && !String(settings.method ?? '').trim()) addIssue(issues, t, 'method', 'methodRequired', 'Cipher method is required.')
}

function addWireGuardIssues(issues: OutboundRequiredIssue[], settings: Record<string, unknown>, t: OutboundText) {
  if (!String(settings.secretKey ?? '').trim()) addIssue(issues, t, 'secretKey', 'wireguardSecretRequired', 'WireGuard secret key is required.')
  for (const issue of wireguardOutboundSettingsIssues(settings)) {
    issues.push({ field: issue.field, message: wireguardOutboundIssueMessage(t, issue) })
  }
}

export function collectOutboundRequiredIssues(ob: Outbound, t: OutboundText): OutboundRequiredIssue[] {
  const issues: OutboundRequiredIssue[] = []
  const p = ob.protocol
  if (p === 'unmanaged') return issues
  if (!String(ob.tag ?? '').trim()) addIssue(issues, t, 'tag', 'tagRequired', 'Enter a tag for this outbound.')
  if (PROXY_ENDPOINT_PROTOCOLS.has(p) || p === 'masque') addServerIssues(issues, p, flattenOutboundSettings(ob), t)
  if (p === 'wireguard') addWireGuardIssues(issues, flattenOutboundSettings(ob), t)
  if (p === 'loopback') {
    const settings = (ob as { settings?: Record<string, unknown> }).settings ?? {}
    if (!String(settings.inboundTag ?? '').trim()) addIssue(issues, t, 'inboundTag', 'inboundTagRequired', 'Inbound tag is required for loopback.')
  }
  return issues
}

export function applyOutboundValidationIssuesToForm(issues: OutboundRequiredIssue[], form: UseFormReturn<Record<string, string>>, t: OutboundText, forceToast: boolean) {
  form.clearErrors(K_TAG)
  const tagIssue = issues.find(issue => issue.field === 'tag')
  if (tagIssue) form.setError(K_TAG, { type: 'validate', message: tagIssue.message })
  const reported = forceToast ? issues : issues.filter(issue => issue.field !== 'tag')
  if (reported.length === 0) return
  toast.error(t('coreEditor.outbound.validation.requiredFieldsTitle', { defaultValue: 'Required fields missing' }), {
    description: reported.map(issue => issue.message).join('\n'),
  })
}
