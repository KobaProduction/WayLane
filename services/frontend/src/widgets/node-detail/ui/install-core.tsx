import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { Download, Power } from 'lucide-react'
import { NODE_CORES, type ServerAssignment } from '@/entities/node'
import { displayedImage, noticeAction, corePicker, type ImageSelection, type InstallImage } from '@/entities/core-release'
import { useInstallImages } from '@/entities/core-release'
import type { ConfigurationOption } from '@/entities/core-config'
import type { CoreRequest } from '../model/core-change'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/shared/ui/alert-dialog'
import { Button } from '@/shared/ui/button'
import { Card, CardContent } from '@/shared/ui/card'
import { NodeActionBar } from './node-registry-panel-overview'
import { CorePicker, type CorePickerProps } from './core-picker'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { supportsSelection } from '../model/server-selection'

type VersionProps = CorePickerProps & {
  extraActions?: ReactNode; rows: ServerAssignment[]; canManage: boolean; stale: boolean
  config?: ConfigurationOption; submit: (change: CoreRequest) => void; configuration: (installed: boolean, action: ReactNode) => ReactNode
  selection?: ImageSelection; select: (next: ImageSelection) => void
}

type ImageProps = { images: InstallImage[]; id: string; loading: boolean; error: boolean }
type PickerProps = ImageProps & { localTag?: string; installedTag?: string; disabled: boolean; setId: (id: string) => void }
type NoticeProps = ImageProps & { uuid: string; engine: string }

function ImageNotice({ images, id, loading, error, uuid, engine }: NoticeProps) {
  const { t } = useTranslation()
  const current = displayedImage(images, id)
  if (loading || error || (current && !current.blocked)) return null
  const reason = current?.notice
  const action = noticeAction(reason)
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
    <span role="status" className="text-sm text-amber-700 dark:text-amber-400">
      {t(reason ?? (id ? 'serverInfo.chooseAgain' : 'runtime.unavailable'), { engine })}
    </span>
    {action === 'configure' && <Button asChild size="sm" variant="link" className="h-auto p-0">
      <Link to={'/nodes/registries?setup=ghcr&node=' + encodeURIComponent(uuid)}>{t('serverInfo.setGhcr')}</Link>
    </Button>}
  </div>
}

function VersionSelect({ images, id, localTag, installedTag, disabled, loading, error, setId }: PickerProps) {
  const { t } = useTranslation()
  const current = displayedImage(images, id)
  const placeholder = error ? 'serverInfo.catalogOffline' : images.length ? 'serverInfo.selectVersion' : 'serverCore.noReleases'
  return <div className="min-w-0 space-y-1.5">
    <label htmlFor="server-version" className="text-sm font-medium">{t('runtime.version')}</label>
    <Select disabled={disabled || !images.length} value={id === 'local' ? id : current?.id ?? ''} onValueChange={setId}>
      <SelectTrigger id="server-version" className="w-full" aria-busy={loading}>
        <SelectValue placeholder={t(loading ? 'nodes.workspace.loading' : placeholder)}>{id === 'local' ? localTag : current?.tag}</SelectValue>
      </SelectTrigger>
      <SelectContent>{localTag && <SelectItem value="local">{localTag}</SelectItem>}{images.map(item => <SelectItem key={item.id} value={item.id}>
        {item.tag}{item.blocked && item.tag !== installedTag && ' · ' + t('serverInfo.unavailable')}
      </SelectItem>)}</SelectContent>
    </Select>
  </div>
}

function ChannelSelect({ channel, disabled, select }: { channel: string; disabled: boolean; select: VersionProps['select'] }) {
  const { t } = useTranslation()
  return <div className="min-w-0 space-y-1.5">
    <label htmlFor="server-channel" className="text-sm font-medium">{t('nodeCoreVersions.channel')}</label>
    <Select disabled={disabled} value={channel} onValueChange={value => select({ channel: value, id: '' })}>
      <SelectTrigger id="server-channel"><SelectValue /></SelectTrigger>
      <SelectContent>{['stable', 'prerelease'].map(key =>
        <SelectItem key={key} value={key}>{t('nodeCoreVersions.channels.' + key)}</SelectItem>)}</SelectContent>
    </Select>
  </div>
}

function useCatalogSelection({ node, engine, rows, selection, current }: VersionProps) {
  const previous = rows.find(row => row.engine === engine)
  const generation = previous?.generation ?? 0
  const catalog = useInstallImages(node.node_uuid, engine, node.capabilities.includes('ghcr.pull.v1'), generation)
  const version = previous?.retry_install ? previous.requested_version : previous?.core_version
  const off = current?.engine === engine && current.runtime_status === 'disabled'
  const picker = corePicker(catalog.data ?? [], selection, version, off)
  return { ...picker, generation, catalog, retry: !!previous?.retry_install }
}

function ChangeConfirmation({ change, disabled, submit, toolbar }: {
  change?: CoreRequest; toolbar: boolean; disabled: boolean; submit: (change: CoreRequest) => void
}) {
  const { t } = useTranslation()
  const [review, setReview] = useState<CoreRequest>()
  const changed = !review || !change || review.engine !== change.engine || review.image?.id !== change.image?.id ||
    review.image?.choice.catalog_revision !== change.image?.choice.catalog_revision ||
    review.generation !== change.generation || review.current?.generation !== change.current?.generation ||
    review.config?.id !== change.config?.id || review.config?.saved?.revision !== change.config?.saved?.revision
  const label = change?.current ? 'serverCore.switch' : 'runtime.install'
  const enable = !!change && !change.image
  const title = enable ? 'runtime.enable' : change && change.current?.engine === change.engine ? 'serverCore.changeVersion' : label
  return <AlertDialog onOpenChange={open => setReview(open ? change : undefined)}>
    <AlertDialogTrigger asChild>
      <Button variant={toolbar ? 'outline' : 'default'} className={toolbar ? 'h-9' : 'h-9 max-sm:w-9 max-sm:px-0'} disabled={disabled || !change}>
        {enable ? <Power className="size-4" /> : <Download className="size-4" />}
        <span className={toolbar ? undefined : 'max-sm:sr-only'}>{t(title)}</span>
      </Button>
    </AlertDialogTrigger>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{t(title)} · {review?.node.display_name}</AlertDialogTitle>
        <AlertDialogDescription>{changed ? t('serverCore.changed') : <ChangeSummary change={review} />}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
        <AlertDialogAction disabled={disabled || changed} onClick={() => review && submit(review)}>{t(enable ? 'runtime.enable' : 'runtime.install')}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

function ChangeSummary({ change }: { change: CoreRequest }) {
  const { t } = useTranslation()
  const engine = NODE_CORES.find(core => core.id === change.engine)?.name
  if (!change.image) return <span className="flex flex-col gap-2">
    <strong className="text-foreground">{engine} v{change.current.core_version}</strong>
    <span>{t('core.configuration')} · {change.config?.name ?? change.current.name ?? t('serverCore.noConfig')}</span>
  </span>
  const warning = change.engine !== 'blazecore' && change.current?.engine === 'blazecore' ? 'nodes.blazecore.stopWarning' : 'serverCore.interruption'
  return <span className="flex flex-col gap-2">
    <strong className="text-foreground">{engine} {change.image.tag}</strong>
    {change.config && <span>{t('core.configuration')} · {change.config.name}</span>}
    {(change.current || change.config) && <span>{t(warning)}</span>}
  </span>
}

function changeAction(props: VersionProps, picker: ReturnType<typeof useCatalogSelection>, locked: boolean) {
  const { current, node, engine, config, submit, stale } = props
  const { resume, release, generation, catalog } = picker
  const disabled = locked || stale || (resume ? !node.capabilities.includes('core.power.v2')
    : catalog.isError || catalog.isFetching || !supportsSelection(node, engine))
  const change = resume && current ? { node, engine, current, generation, config }
    : release && { node, engine, current, image: release, generation, config }
  return <ChangeConfirmation change={change} toolbar={!!props.extraActions} disabled={disabled} submit={submit} />
}

export function InstallCore(props: VersionProps) {
  const { t } = useTranslation()
  const { node, engine, current, canManage, setEngine, select } = props
  const selection = useCatalogSelection(props)
  const { catalog, images, id, channel, release, retry, localTag, resume } = selection
  const locked = !canManage || !node.capabilities.includes('core.runtime.v1')
  const title = NODE_CORES.find(core => core.id === engine)?.name ?? engine
  const installedTag = current?.engine === engine ? 'v' + current.core_version : undefined
  const picker = { images, id, installedTag, localTag, loading: catalog.isPending, error: catalog.isError && !catalog.data }
  const installed = current?.runtime_status === 'running' && current.engine === engine && (!release || release.tag === installedTag)
  const action = changeAction(props, selection, locked)
  return <>
    {props.extraActions && <NodeActionBar>{canManage && action}{props.extraActions}</NodeActionBar>}
    <Card><CardContent className="flex flex-col gap-3 p-4">
      <div className="grid items-end gap-3 sm:grid-cols-[minmax(8rem,1fr)_minmax(10rem,1.2fr)_minmax(8rem,1fr)]">
        <CorePicker {...{ node, engine, current, setEngine }} disabled={locked || retry} />
        <ChannelSelect channel={channel} disabled={locked} select={select} />
        <VersionSelect {...picker} disabled={locked} setId={value => select({ channel, id: value })} />
      </div>
      {(!node.capabilities.includes('core.runtime.v1') || (resume && !node.capabilities.includes('core.power.v2'))) &&
        <p className="text-sm text-muted-foreground">{t('runtime.updateNode')}</p>}
      {!resume && !!images.length && <ImageNotice {...picker} uuid={node.node_uuid} engine={title} />}
      {props.configuration(installed, action)}
    </CardContent></Card>
  </>
}
