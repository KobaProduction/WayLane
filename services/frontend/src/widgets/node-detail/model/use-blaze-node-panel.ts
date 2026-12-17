import type { NodeRegistration } from '@/entities/node'
import { assignmentError, isUnresolvedAssignment, planAssignment, recheckAssignmentStatus, type AssignmentPlan } from '@/features/apply-core-profile'
import { $fetch } from '@/shared/api/http'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { BLAZE_STABLE_IMAGE, BLAZE_RELEASE_IMAGES, approvedBlazeImage, blazeReleaseImage, blazePorts, savedProfileBlock, type BlazeReleaseSelection, type Protocol, type Lifecycle, type Profile, type Access, type Choices, type Preset, type SavedConfig, type Action } from './blaze-node-profile'

export type UnresolvedNodeAssignment = { url: string; item: AssignmentPlan }

export interface BlazeNodePanelProps {
  node: NodeRegistration; canManage: boolean; canReadGroups: boolean; canReadPresets: boolean; canReadSettings: boolean; canBindTLS: boolean
  unresolved: UnresolvedNodeAssignment | undefined
  onUnresolved: (next: UnresolvedNodeAssignment | undefined) => void
}

function nodeBlazeCapabilities(node: NodeRegistration) {
  const supported = node.capabilities.includes('blazecore.json.v1')
  const releaseSelectionSupported = node.capabilities.includes('blazecore.release-selection.v1')
  const nativeEditorSupported = node.capabilities.includes('blazecore.document.v1')
  const managed = ['blazecore.management.v1', 'blazecore.access.v1', 'blazecore.profile.v1'].every(c => node.capabilities.includes(c))
  return { supported, releaseSelectionSupported, nativeEditorSupported, managed }
}

function useBlazeLifecycleState() {
  const [lifecycle, setLifecycle] = useState<Lifecycle | null>(null)
  const [releaseSelection, setReleaseSelection] = useState<BlazeReleaseSelection>('stable')
  const [customImage, setCustomImage] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [action, setAction] = useState<Action | null>(null)
  return { lifecycle, setLifecycle, releaseSelection, setReleaseSelection, customImage, setCustomImage, busy, setBusy, error, setError, action, setAction }
}

function useBlazeProfileState() {
  const [profile, setProfile] = useState<Profile | null>(null)
  const [access, setAccess] = useState<Access | null>(null)
  const [groups, setGroups] = useState<Choices[]>([])
  const [presets, setPresets] = useState<Preset[]>([])
  const [savedConfigs, setSavedConfigs] = useState<SavedConfig[]>([])
  const [selectedSavedConfigId, setSelectedSavedConfigId] = useState('')
  const [host, setHost] = useState('')
  const [presetId, setPresetId] = useState('')
  const [groupId, setGroupId] = useState('')
  const [ports, setPorts] = useState<Record<Protocol, string>>({ vless: '', vmess: '', trojan: '' })
  return { profile, setProfile, access, setAccess, groups, setGroups, presets, setPresets, savedConfigs, setSavedConfigs, selectedSavedConfigId, setSelectedSavedConfigId, host, setHost, presetId, setPresetId, groupId, setGroupId, ports, setPorts }
}

function useBlazeAssignmentState() {
  const [preview, setPreview] = useState<{ url: string; config: SavedConfig; item: AssignmentPlan } | null>(null)
  const [checking, setChecking] = useState(false)
  const [rechecking, setRechecking] = useState(false)
  const reading = useRef(false)
  const [resolvedAssignment, setResolvedAssignment] = useState<AssignmentPlan | null>(null)
  return { preview, setPreview, checking, setChecking, rechecking, setRechecking, reading, resolvedAssignment, setResolvedAssignment }
}

type LifecycleState = ReturnType<typeof useBlazeLifecycleState>
type ProfileState = ReturnType<typeof useBlazeProfileState>
type AssignmentState = ReturnType<typeof useBlazeAssignmentState>
type Capabilities = ReturnType<typeof nodeBlazeCapabilities>
type Refresh = () => Promise<void>
type PanelState = LifecycleState & ProfileState
type CanRead = Pick<BlazeNodePanelProps, 'canManage' | 'canReadGroups' | 'canReadPresets'>

function hydrateRelease(state: LifecycleState, image: string | undefined) {
  if (!image) return
  const known = (Object.keys(BLAZE_RELEASE_IMAGES) as (keyof typeof BLAZE_RELEASE_IMAGES)[]).find(channel => BLAZE_RELEASE_IMAGES[channel] === image)
  state.setReleaseSelection(known ?? 'custom')
  if (!known) state.setCustomImage(image)
}

function runningBlaze(lifecycle: Lifecycle | null) {
  return lifecycle?.status === 'running' && lifecycle.generation === lifecycle.applied_generation && approvedBlazeImage(lifecycle.image ?? '')
}

function clearProfile(state: ProfileState) {
  state.setProfile(null)
  state.setAccess(null)
}

function hydrateProfile(state: ProfileState, profile: Profile, access: Access, configs: SavedConfig[]) {
  state.setSavedConfigs(configs)
  state.setSelectedSavedConfigId(profile.source_config_id ?? '')
  state.setProfile(profile)
  state.setAccess(access)
  state.setHost(profile.host ?? '')
  state.setPresetId(profile.preset_id ?? '')
  state.setGroupId(access.group_id?.toString() ?? '')
  state.setPorts({ vless: profile.ports.vless?.toString() ?? '', vmess: profile.ports.vmess?.toString() ?? '', trojan: profile.ports.trojan?.toString() ?? '' })
}

async function refreshBlazeChoices(read: CanRead, state: ProfileState) {
  const { canReadGroups, canReadPresets } = read
  const [groupChoices, tlsChoices] = await Promise.all([
    canReadGroups ? $fetch<{ groups: Choices[] }>('/api/groups', { query: { limit: 200 } }).then(r => r.groups).catch(() => []) : [],
    canReadPresets ? $fetch<Preset[]>('/api/tls-presets').catch(() => []) : [],
  ])
  state.setGroups(groupChoices)
  state.setPresets(tlsChoices)
}

async function refreshBlazeProfile(base: string, read: CanRead, state: ProfileState) {
  const { canManage } = read
  const [nextProfile, nextAccess, configList] = await Promise.all([
    $fetch<Profile>(base + '/profile'), $fetch<Access>(base + '/access'),
    canManage ? $fetch<{ items: SavedConfig[] }>('/api/core-configurations/blazecore').catch(() => ({ items: [] })) : Promise.resolve({ items: [] }),
  ])
  hydrateProfile(state, nextProfile, nextAccess, configList.items)
  await refreshBlazeChoices(read, state)
}

function bindBlazeRefresh(base: string, read: CanRead, capabilities: Capabilities, state: PanelState) {
  return async () => {
    state.setBusy(true)
    state.setError(false)
    try {
      const life = await $fetch<Lifecycle>(base)
      state.setLifecycle(life)
      hydrateRelease(state, life.image)
      if (!life.configured || !capabilities.supported || !capabilities.managed || !runningBlaze(life)) return clearProfile(state)
      await refreshBlazeProfile(base, read, state)
    } catch {
      state.setError(true)
      state.setLifecycle(null)
      clearProfile(state)
    } finally { state.setBusy(false) }
  }
}

function useBlazeRefresh(base: string, props: BlazeNodePanelProps, caps: Capabilities, state: PanelState) {
  const { canManage, canReadGroups, canReadPresets } = props
  const { supported, managed } = caps
  const refresh = useMemo(() => bindBlazeRefresh(base, { canManage, canReadGroups, canReadPresets }, caps, state),
    [base, canManage, canReadGroups, canReadPresets, supported, managed])
  useEffect(() => { void refresh() }, [refresh])
  return refresh
}

type Translate = (key: string) => string

function bindBlazeSubmit(canManage: boolean, { action, busy, setBusy, setAction }: LifecycleState, refresh: Refresh, tr: Translate) {
  return async () => {
    if (!action || !canManage || busy) return
    setBusy(true)
    try {
      await $fetch(action.path, { method: 'PUT', body: action.body })
      toast.success(tr('queued'))
      setAction(null)
      await refresh()
    } catch {
      toast.error(tr('saveFailed'))
      setAction(null)
      await refresh()
    } finally { setBusy(false) }
  }
}

function liveProfileEditable({ canManage, unresolved }: BlazeNodePanelProps, { supported, managed }: Capabilities, state: PanelState, running: boolean) {
  return canManage && supported && managed && running && !state.busy && !state.error && !unresolved && state.profile !== null && state.access !== null
}

function validProfileHost(host: string) {
  return host.length <= 253 && host.includes('.') && host.split('.').every(p => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(p))
    && !/^\d+$/.test(host.slice(host.lastIndexOf('.') + 1))
}

function blazeReleaseState(state: PanelState, { releaseSelectionSupported }: Capabilities) {
  const { lifecycle, releaseSelection, customImage } = state
  const running = runningBlaze(lifecycle)
  const releaseImage = blazeReleaseImage(releaseSelection, customImage)
  const validReleaseImage = approvedBlazeImage(releaseImage)
  const releaseAllowed = releaseImage === BLAZE_STABLE_IMAGE || releaseSelectionSupported
  return { running, releaseImage, validReleaseImage, releaseAllowed }
}

function blazeProfileState(props: BlazeNodePanelProps, caps: Capabilities, state: PanelState, running: boolean) {
  const { canBindTLS } = props
  const { ports, host, presetId, profile, savedConfigs, selectedSavedConfigId, groupId, groups } = state
  const { nativeEditorSupported } = caps
  const parsed = blazePorts(ports)
  const canEdit = liveProfileEditable(props, caps, state, running)
  const validHost = validProfileHost(host)
  const canSave = canEdit && canBindTLS && parsed !== null && Object.keys(parsed).length > 0 && validHost && !!presetId
  const selectedSavedConfig = savedConfigs.find(item => item.id === selectedSavedConfigId)
  const assignmentBlock = savedProfileBlock(nativeEditorSupported, profile)
  const canPlan = canEdit && assignmentBlock === null
  const selectedGroup = groupId ? Number(groupId) : null
  const validGroup = selectedGroup === null || (Number.isSafeInteger(selectedGroup) && selectedGroup > 0
    && groups.some(g => g.id === selectedGroup && !g.is_disabled))
  return { parsed, canEdit, canSave, selectedSavedConfig, assignmentBlock, canPlan, selectedGroup, validGroup }
}

type ProfileView = ReturnType<typeof blazeProfileState>

async function buildBlazePreview(node: NodeRegistration, lifecycle: Lifecycle, profile: Profile, config: SavedConfig) {
  const url = '/api/core-configurations/blazecore/' + encodeURIComponent(config.id)
  const target = { node_uuid: node.node_uuid, display_name: node.display_name, generation: lifecycle.generation, profile_revision: profile.revision }
  const item = await planAssignment(url, config.revision, target)
  return { url, config, item }
}

function showBlazeAssignmentError(reason: unknown, editor: Translate) {
  const message = reason instanceof Error ? reason.message : String(reason)
  toast.error(editor(assignmentError(message)))
}

function bindBlazePreflight(props: BlazeNodePanelProps, view: ProfileView, state: PanelState, assignment: AssignmentState, editor: Translate) {
  const { node } = props
  const { canPlan, selectedSavedConfig } = view
  const { lifecycle, profile, setBusy } = state
  const { checking, setResolvedAssignment, setChecking, setPreview } = assignment
  return async () => {
    if (!canPlan || !selectedSavedConfig || !lifecycle || !profile || checking) return
    setResolvedAssignment(null)
    setChecking(true)
    setBusy(true)
    try {
      setPreview(await buildBlazePreview(node, lifecycle, profile, selectedSavedConfig))
    } catch (reason) {
      showBlazeAssignmentError(reason, editor)
    } finally {
      setBusy(false)
      setChecking(false)
    }
  }
}

async function applyBlazeReceipt(url: string, item: AssignmentPlan, onUnresolved: BlazeNodePanelProps['onUnresolved'], setResolved: AssignmentState['setResolvedAssignment'], refresh: Refresh) {
  if (isUnresolvedAssignment(item)) {
    onUnresolved({ url, item })
    return
  }
  onUnresolved(undefined)
  setResolved(item)
  await refresh()
}

function bindBlazeRecheck(props: BlazeNodePanelProps, assignment: AssignmentState, refresh: Refresh) {
  const { node, canManage, unresolved, onUnresolved } = props
  const { reading, setRechecking, setResolvedAssignment } = assignment
  return async () => {
    if (!canManage || !unresolved || unresolved.item.target.node_uuid !== node.node_uuid || reading.current) return
    reading.current = true
    setRechecking(true)
    try {
      const item = await recheckAssignmentStatus(unresolved.url, unresolved.item)
      await applyBlazeReceipt(unresolved.url, item, onUnresolved, setResolvedAssignment, refresh)
    } finally {
      reading.current = false
      setRechecking(false)
    }
  }
}

function useBlazeAssignment(props: BlazeNodePanelProps, view: ProfileView, state: PanelState, refresh: Refresh, editor: Translate) {
  const assignment = useBlazeAssignmentState()
  return {
    ...assignment,
    checkAssignment: bindBlazePreflight(props, view, state, assignment, editor),
    checkUnresolved: bindBlazeRecheck(props, assignment, refresh),
  }
}

function requestConfirmation(base: string, setAction: LifecycleState['setAction'], tr: Translate) {
  return (path: string, body: Record<string, unknown>, title: string, description: string) => {
    const imageSuffix = path === base && body.action === 'deploy' ? '\n' + String(body.image) : ''
    setAction({ path, body, title: tr(title), description: tr(description) + imageSuffix })
  }
}

export function useBlazeNodePanel(props: BlazeNodePanelProps) {
  const { node, canManage } = props
  const { t } = useTranslation()
  const tr = (key: string) => t('nodes.blazecore.' + key)
  const editor = (key: string) => t('coreEditor.blaze.' + key)
  const base = '/api/node-registry/nodes/' + encodeURIComponent(node.node_uuid) + '/blazecore'
  const caps = nodeBlazeCapabilities(node)
  const state = { ...useBlazeLifecycleState(), ...useBlazeProfileState() }
  const refresh = useBlazeRefresh(base, props, caps, state)
  const release = blazeReleaseState(state, caps)
  const profile = blazeProfileState(props, caps, state, release.running)
  const assignment = useBlazeAssignment(props, profile, state, refresh, editor)
  const submit = bindBlazeSubmit(canManage, state, refresh, tr)
  const ask = requestConfirmation(base, state.setAction, tr)
  return { ...props, ...caps, ...state, ...release, ...profile, ...assignment, ask, submit, refresh, base, tr, editor, t }
}

export type BlazeNodePanelState = ReturnType<typeof useBlazeNodePanel>
