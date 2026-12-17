import { $fetch } from '@/shared/api/http'
import type { PolicyLanguage, PolicyReason, ResponsePolicy, ResponsePolicySnapshot, ResponsePreview } from '../model/response-policy-contract'

const endpoint = '/api/subscription-response-policies'

type ResponsePolicyPreviewInput = {
  config: ResponsePolicy
  user_agent: string
  accept: string
  accept_language: PolicyLanguage
  client_format: 'links_base64' | 'links' | 'clash' | 'xray' | 'sing_box'
  reason: PolicyReason
}

export function readResponsePolicies() {
  return $fetch<ResponsePolicySnapshot>(endpoint)
}

export function updateResponsePolicies(revision: number, config: ResponsePolicy) {
  return $fetch<ResponsePolicySnapshot>(endpoint, { method: 'PUT', body: { revision, config } })
}

export function previewResponsePolicy(body: ResponsePolicyPreviewInput) {
  return $fetch<ResponsePreview>(endpoint + '/preview', { method: 'POST', body })
}
