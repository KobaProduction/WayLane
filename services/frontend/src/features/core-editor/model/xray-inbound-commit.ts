import type { Inbound, Profile } from '@waylane/xray-config-kit'
import { normalizeWireguardInboundForCommit } from '../lib/wireguard-xray-fields'
import { prepareInboundModification, type InboundCommitFields } from '../lib/xray-inbound-transitions'

type CommitContext = {
  assertStreamFormsCommittable: (inbound: Inbound) => boolean
  updateXrayProfile: (update: (profile: Profile) => Profile) => void
  finalizeDetailClose: () => void
}

type NewInboundCommit = CommitContext & {
  profile: Profile | null | undefined
  draftInbound: Inbound | null
  isManagedReality: () => boolean
  assertNoPersistBlockingErrors: () => boolean
  assertInboundCreateFields: (draft: Inbound) => Promise<boolean>
  readWireguard: () => InboundCommitFields['wireguard']
  setSelected: (index: number) => void
}

export async function commitNewInbound(input: NewInboundCommit): Promise<void> {
  const { profile, draftInbound } = input
  if (!profile || input.isManagedReality()) return
  if (!draftInbound || draftInbound.protocol === 'unmanaged' || !input.assertNoPersistBlockingErrors()) return
  if (!(await input.assertInboundCreateFields(draftInbound))) return
  const insertAt = profile.inbounds.length
  const committed = normalizeWireguardInboundForCommit(draftInbound, input.readWireguard())
  if (!input.assertStreamFormsCommittable(committed)) return
  input.updateXrayProfile(current => ({ ...current, inbounds: [...current.inbounds, committed] }))
  input.setSelected(insertAt)
  input.finalizeDetailClose()
}

type EditedInboundCommit = CommitContext & {
  dialogMode: 'add' | 'edit'
  inbound: Inbound | undefined
  selected: number
  assertInboundEditMode: () => boolean
  assertUniqueCommitTag: () => boolean
  assertEditFields: (inbound: Inbound) => Promise<boolean>
  validateWireguardInboundForCommit: (inbound: Inbound) => boolean
  readCommitFields: () => InboundCommitFields
  syncCommittedInboundFields: (inbound: Inbound) => void
}

export function replaceProfileInbound(profile: Profile, index: number, inbound: Inbound): Profile {
  const next = [...profile.inbounds]
  next[index] = inbound
  return { ...profile, inbounds: next }
}

export async function commitEditedInbound(input: EditedInboundCommit): Promise<void> {
  const { inbound, dialogMode, selected } = input
  if (dialogMode !== 'edit' || !inbound || !input.assertInboundEditMode() || !input.assertUniqueCommitTag()) return
  if (!(await input.assertEditFields(inbound))) return
  if (!input.validateWireguardInboundForCommit(inbound)) return
  const next = prepareInboundModification(inbound, input.readCommitFields())
  if (!input.assertStreamFormsCommittable(next)) return
  input.updateXrayProfile(current => replaceProfileInbound(current, selected, next))
  input.syncCommittedInboundFields(next)
  input.finalizeDetailClose()
}
