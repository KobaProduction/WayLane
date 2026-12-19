import { useTranslation } from 'react-i18next'
import { SelectItem } from '@/shared/ui/select'
import { visibleCoreRelease, type CoreVersionChannel } from '../model/core-versions'
import { CoreVersionSelect } from './core-version-select'

const channelLabels = {
  stable: 'nodeCoreVersions.channels.stable',
  prerelease: 'nodeCoreVersions.channels.prerelease',
  nightly: 'nodeCoreVersions.channels.nightly',
} as const

type Props = {
  view: ReturnType<typeof visibleCoreRelease>
  disabled: boolean
  changeChannel: (channel: CoreVersionChannel) => void
  select: (id: string) => void
}

export function CoreVersionPicker({ view, disabled, changeChannel, select }: Props) {
  const { t } = useTranslation()
  const { channel, channels, options, selection } = view
  return <div className="grid gap-3 sm:grid-cols-2">
    <CoreVersionSelect label={t('nodeCoreVersions.channel')} value={channel}
      placeholder={t('nodeCoreVersions.chooseChannel')} disabled={disabled || !channels.length}
      onChange={value => {
        const nextChannel = channels.find(item => item === value)
        if (nextChannel) changeChannel(nextChannel)
      }}>
      {channels.map(item => <SelectItem key={item} value={item}>{t(channelLabels[item])}</SelectItem>)}
    </CoreVersionSelect>
    <CoreVersionSelect label={t('nodeCoreVersions.version')} value={selection?.id ?? ''}
      placeholder={t('nodeCoreVersions.choose')} disabled={disabled || !options.some(row => row.selectable)}
      onChange={value => { if (options.some(row => row.id === value && row.selectable)) select(value) }}>
      {options.map(row => <SelectItem key={row.id} value={row.id} disabled={!row.selectable}><bdi>{row.tag}</bdi></SelectItem>)}
    </CoreVersionSelect>
  </div>
}
