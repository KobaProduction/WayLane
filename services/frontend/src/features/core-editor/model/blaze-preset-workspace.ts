
import { nativePresetShapeCompatible, type NativePresetPlacement } from '../lib/blaze-native-preset-targets'
import { presetSlotModes, type NativePresetTarget, type NativePresetValueShape } from '../lib/native-preset-slots'
import { validNativePresetPointer } from '@/entities/core-preset'
import type { BlazePresetBindingChange } from '../lib/blaze-document-draft'

export type PresetCandidate = {
  id: string
  name: string
  kind: string
  engine: 'any' | 'xray' | 'blazecore' | 'wg'
  revision: number
  compatible: boolean
  reason: 'engine_mismatch' | 'unsupported_kind' | 'already_bound' | null
  overlay_compatible: boolean
  overlay_reason: 'engine_mismatch' | 'already_bound' | 'unsupported_target' | null
  required_slot?: string
  required_mode?: 'replace' | 'merge'
  value_shape?: NativePresetValueShape
}
export type Bound = {
  block_id: string
  name: string
  kind: string
  engine: string
  pinned_revision: number | null
  current_revision: number
  stale: boolean
  insertion_mode: 'append' | 'replace' | 'merge' | 'concat'
  target_pointer: string | null
}
export type NativePresetWorkspace = { config_id: string; revision: number; candidates: PresetCandidate[]; bindings: Bound[];
  targets: NativePresetTarget[] }
export type NativePresetAttachPreview = {
  config_id: string
  core_revision: number
  block_id: string
  block_revision: number
  block_name: string
  kind: string
  added_entries: Array<{ name: string; kind: string }>
  insertion_mode: 'append' | 'replace' | 'merge' | 'concat'
  target_pointer: string | null
  runtime_state: 'not_queued'
  requires_manual_node_apply: true
}

export type AttachPreset = Extract<BlazePresetBindingChange, { operation: 'preset_binding_attach' }>

export function presetAttachInput(candidate: PresetCandidate, pin: boolean, insertionMode: NativePresetPlacement, targetPointer: string): AttachPreset {
  return {
    operation: 'preset_binding_attach',
    block_id: candidate.id,
    expected_block_revision: candidate.revision,
    pin,
    insertion_mode: insertionMode,
    ...(insertionMode !== 'append' ? { target_pointer: targetPointer.trim() } : {}),
  }
}

export type BindingReceipt = NativePresetAttachPreview & { pin: boolean }

export async function stagePreviewedBinding(
  document: { configId: string; revision: number; canEdit: boolean },
  preview: BindingReceipt | null, input: AttachPreset, stage: (change: AttachPreset) => Promise<boolean>,
) {
  if (!document.canEdit || !preview || preview.config_id !== document.configId || preview.core_revision !== document.revision) return false
  if (preview.block_id !== input.block_id || preview.block_revision !== input.expected_block_revision ||
      preview.insertion_mode !== input.insertion_mode || preview.target_pointer !== (input.target_pointer ?? null) ||
      preview.pin !== input.pin) return false
  return stage(input)
}

function targetForPointer(targets: NativePresetTarget[], pointer: string) {
  return targets.find(entry => {
    const prefix = entry.pointer ?? '/' + entry.index
    return pointer === prefix || pointer.startsWith(prefix + '/')
  })
}

type MatchSlot = NonNullable<NativePresetTarget['slots']>[number] | undefined

function candidateMatchesSlot(candidate: PresetCandidate, placement: NativePresetPlacement, matchedSlot: MatchSlot, expectedShape: Parameters<typeof nativePresetShapeCompatible>[1]) {
  const isOverlay = placement !== 'append'
  if (!(isOverlay ? candidate.overlay_compatible : candidate.compatible)) return false
  if (candidate.engine === 'wg' && (!isOverlay || !matchedSlot?.field.startsWith('wg.'))) return false
  if (!nativePresetShapeCompatible(candidate.value_shape, expectedShape)) return false
  if (candidate.required_slot) return matchedSlot?.field === candidate.required_slot && placement === candidate.required_mode
  const certificateTarget = matchedSlot?.field === 'tls.certificate_pair'
  if (candidate.kind === 'tls-pair') return placement === 'merge' && certificateTarget
  return !certificateTarget && !matchedSlot?.portable_only
}

export function presetPlacementFields(workspace: NativePresetWorkspace | null, placement: NativePresetPlacement, targetPointer: string) {
  const isOverlay = placement !== 'append'
  const trimmedPointer = targetPointer.trim()
  const selectedTarget = targetForPointer(workspace?.targets ?? [], targetPointer)
  const selectedEntryIndex = selectedTarget ? String(selectedTarget.index) : ''
  const availableSlots = selectedTarget?.slots ?? []
  const matchedSlot = availableSlots.find(slot => slot.pointer === trimmedPointer)
  const modes = presetSlotModes(matchedSlot)
  const expectedShape = isOverlay ? matchedSlot?.shape ?? null : null
  const compatibleCandidates = (workspace?.candidates ?? []).filter(candidate =>
    (!isOverlay || modes.some(mode => mode === placement)) && candidateMatchesSlot(candidate, placement, matchedSlot, expectedShape))
  const boundPointer = isOverlay ? workspace?.bindings.find(binding => binding.target_pointer === trimmedPointer) : undefined
  return {
    isOverlay, selectedTarget, selectedEntryIndex, availableSlots, matchedSlot, modes,
    compatibleCandidates, boundPointer, pointerReady: !isOverlay || validNativePresetPointer(trimmedPointer),
  }
}

export function presetTlsTargets(workspace: NativePresetWorkspace | null, tlsTargetPointer: string) {
  const tlsSlots = (workspace?.targets ?? []).flatMap(target => (target.slots ?? [])
    .filter(slot => slot.field === 'tls.certificate_pair' && slot.target_kind === 'tls')
    .map(slot => ({ pointer: slot.pointer, label: `${target.name} · TLS #${(slot.target_index ?? 0) + 1}` })))
  const tlsTargetSlot = tlsSlots.find(slot => slot.pointer === tlsTargetPointer) ?? (tlsSlots.length === 1 ? tlsSlots[0] : null)
  const tlsAlreadyBound = !!tlsTargetSlot && !!workspace?.bindings.find(binding => binding.target_pointer === tlsTargetSlot.pointer)
  return { tlsSlots, tlsTargetSlot, tlsAlreadyBound }
}
