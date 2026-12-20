export type InstallImage = {
  id: string
  tag: string
  channel: string
  blocked: boolean
  requiresStop?: boolean
  notice: string
  choice: { catalog_revision: string; release_id: string; expected_digest?: string }
}

export type InstallReview = { image: InstallImage; generation: number }

export function selectImage(images: InstallImage[], id: string) {
  const available = images.filter(row => !row.blocked)
  if (id) return available.find(row => row.id === id)
  return available.find(row => row.channel === 'stable') ?? available[0]
}

export function displayedImage(images: InstallImage[], id: string) {
  if (id) return images.find(row => row.id === id)
  return selectImage(images, '') ?? images.find(row => row.channel === 'stable') ?? images[0]
}

export function unchangedReview(review: InstallReview, image: InstallImage | undefined, generation: number) {
  const previous = review.image
  return !!image && !image.blocked && review.generation === generation && previous.id === image.id &&
    previous.tag === image.tag && previous.channel === image.channel && previous.choice.catalog_revision === image.choice.catalog_revision &&
    previous.choice.expected_digest === image.choice.expected_digest
}

export function imageNotice(row: { status: string; reason?: string | null }) {
  if (row.reason === 'registry_pull_capability_missing') return 'serverInfo.pullUpdate'
  if (row.status === 'incompatible_node') return 'serverInfo.incompatible'
  if (row.status === 'needs_stop') return 'serverInfo.needsStop'
  if (row.reason === 'registry_image_unavailable') return 'serverInfo.imageMissing'
  if (row.reason === 'source_unverified') return 'serverInfo.sourceMissing'
  if (row.reason === 'image_metadata_unverified') return 'serverInfo.imageMismatch'
  if (row.reason === 'official_attestation_unverified') return 'serverInfo.stableSignature'
  if (row.status === 'registry_unavailable') return row.reason === 'registry_auth_required' ? 'serverInfo.registry' : 'serverInfo.registryOffline'
  return 'serverInfo.unavailable'
}

export function noticeAction(reason?: string) {
  if (reason === 'serverInfo.registry') return 'configure'
  return 'none'
}

export type ImageSelection = { channel: string; id: string }

export function releaseChannel(item: InstallImage) {
  return item.channel === 'stable' ? 'stable' : 'prerelease'
}

export function releasePicker(images: InstallImage[], selection?: ImageSelection, version?: string | null) {
  const running = images.find(item => item.tag === 'v' + version)
  const initial = running ?? displayedImage(images, '')
  const channel = selection?.channel ?? (initial ? releaseChannel(initial) : 'stable')
  const options = images.filter(item => releaseChannel(item) === channel)
  const id = selection?.id ?? running?.id ?? ''
  return { channel, images: options, id, release: selectImage(options, id) }
}

export function corePicker(images: InstallImage[], selection: ImageSelection | undefined, version?: string | null, disabled = false) {
  if (!disabled || !version) return { ...releasePicker(images, selection, version), resume: false, localTag: undefined }
  const tag = 'v' + version
  const known = images.find(item => item.tag === tag)
  const choice = selection?.id === 'local' ? undefined : selection
  const picker = releasePicker(images, choice ?? (known ? undefined : { channel: 'stable', id: 'local' }), version)
  const localTag = !known && picker.channel === 'stable' ? tag : undefined
  const resume = picker.id === 'local' || displayedImage(picker.images, picker.id)?.tag === tag
  return { ...picker, localTag, resume, release: resume ? undefined : picker.release }
}
