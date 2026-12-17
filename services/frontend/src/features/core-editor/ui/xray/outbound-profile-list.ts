
import type { JsonObject, Outbound, Profile } from '@waylane/xray-config-kit'

export function replaceOutbound(profile: Profile, index: number, ob: Outbound): Profile {
  return updateOutbounds(profile, outbounds => {
    const list = [...outbounds]
    list[index] = ob
    return list
  })
}


export function removeOutbound(profile: Profile, index: number): Profile {
  return updateOutbounds(profile, outbounds => outbounds.filter((_: Outbound, i: number) => i !== index))
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}


function uniqueOutboundTags(outbounds: Outbound[] | undefined): string[] {
  return [...new Set((outbounds ?? []).map(outbound => String(outbound.tag ?? '').trim()).filter(Boolean))]
}

/** Outbound protocols that should never be auto-included as observation subjects (no useful probe target). */
const OBSERVATION_EXCLUDED_PROTOCOLS = new Set(['blackhole', 'dns', 'loopback'])

function uniqueObservableOutboundTags(outbounds: Outbound[] | undefined): string[] {
  return uniqueOutboundTags((outbounds ?? []).filter(outbound => !OBSERVATION_EXCLUDED_PROTOCOLS.has(outbound.protocol as string)))
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map(item => String(item).trim()).filter(Boolean)
}

function sameStringSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  const bs = new Set(b)
  return a.every(item => bs.has(item))
}


function observationSelectors(topLevel: JsonObject | undefined, previousTags: string[], nextTags: string[]) {
  let nextTopLevel: JsonObject | undefined
  for (const key of ['observatory', 'burstObservatory'] as const) {
    const source = topLevel?.[key]
    if (!isJsonObject(source)) continue
    const current = readStringArray(source.subjectSelector)
    if (!sameStringSet(current, previousTags) || sameStringSet(current, nextTags)) continue
    nextTopLevel = { ...(nextTopLevel ?? topLevel), [key]: { ...source, subjectSelector: nextTags } }
  }
  return nextTopLevel
}

function syncAutoManagedObservationSubjectSelectors(profile: Profile, previousOutbounds: Outbound[] | undefined): Profile {
  const previousTags = uniqueObservableOutboundTags(previousOutbounds)
  const nextTags = uniqueObservableOutboundTags(profile.outbounds)
  const topLevel = observationSelectors(profile.raw?.topLevel, previousTags, nextTags)
  if (!topLevel) return profile
  return { ...profile, raw: { ...(profile.raw ?? {}), topLevel } } as Profile
}

export function updateOutbounds(profile: Profile, mutator: (outbounds: Outbound[]) => Outbound[]): Profile {
  const currentOutbounds = profile.outbounds ?? []
  return syncAutoManagedObservationSubjectSelectors({ ...profile, outbounds: mutator(currentOutbounds) }, currentOutbounds)
}
