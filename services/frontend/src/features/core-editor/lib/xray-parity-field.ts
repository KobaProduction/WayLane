import type { XrayGeneratedFormField } from '@waylane/xray-config-kit'

/** Tags available from the current profile — used to render pickers for routing / balancer parity fields. */
export type XrayProfileTagOptions = {
  readonly outboundTags: readonly string[]
  readonly inboundTags: readonly string[]
  readonly balancerTags: readonly string[]
}

/** Normalizes Go/JSON field names for `coreEditor.transportFields.<key>` labels. */
export function normalizeXrayParityFieldKey(field: XrayGeneratedFormField): string {
  return String(field.go || field.json || '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toLowerCase()
}

export function isBooleanParityField(field: XrayGeneratedFormField): boolean {
  const key = normalizeXrayParityFieldKey(field)
  return field.type === 'bool' || key === 'xpaddingobfsmode'
}

export function isJsonRawMessageField(field: XrayGeneratedFormField): boolean {
  const key = normalizeXrayParityFieldKey(field)
  return key === 'obfuscationheaders' || key === 'headerconfig'
}
