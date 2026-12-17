import type { Profile } from '@waylane/xray-config-kit'
import type { TFunction } from 'i18next'

/** Which list entry is being edited so its current tag is not counted as a conflict with itself. */
export type ProfileTagIgnore = {
  owner: 'inbound' | 'outbound' | 'balancer' | 'routingRule'
  index: number
}

function normTag(raw: unknown): string {
  return String(raw ?? '').trim()
}

type TagSource = {
  owner: ProfileTagIgnore['owner']
  entries: readonly object[]
}

function tagSources(profile: Profile): TagSource[] {
  return [
    { owner: 'inbound', entries: profile.inbounds ?? [] },
    { owner: 'outbound', entries: profile.outbounds ?? [] },
    { owner: 'balancer', entries: profile.routing?.balancers ?? [] },
    { owner: 'routingRule', entries: profile.routing?.rules ?? [] },
  ]
}

function hasTag(source: TagSource, candidate: string, ignore?: ProfileTagIgnore): boolean {
  return source.entries.some((entry, index) => {
    if (ignore?.owner === source.owner && ignore.index === index) return false
    return normTag((entry as { tag?: unknown } | undefined)?.tag) === candidate
  })
}

/** Check collisions across Xray profile collections, excluding the entry being edited. */
export function profileTagHasDuplicateUsage(profile: Profile, candidateRaw: string, ignore?: ProfileTagIgnore): boolean {
  const candidate = normTag(candidateRaw)
  return candidate !== '' && tagSources(profile).some(source => hasTag(source, candidate, ignore))
}

export function profileDuplicateTagMessage(t: TFunction, tagValue: string): string {
  const tag = tagValue.trim()
  return t('coreEditor.validation.duplicateTagProfile', {
    tag,
    defaultValue: `Tag "${tag}" is already used by another inbound, outbound, routing balancer, or routing rule.`,
  })
}
