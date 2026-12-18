import { FormControl, FormItem, FormLabel } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Switch } from '@/shared/ui/switch'
import type { TFunction } from 'i18next'
import { getTransportMetaValue, xhttpDefaultPaddingBytes } from '../../lib/xray-inbound-xhttp'

type XhttpSettingsModel = {
  t: TFunction
  xhttpExtra: Record<string, unknown> | null
  xPaddingObfsEnabled: boolean
  sessionIdTableCustomMode: boolean
  setSessionIdTableCustomMode: (custom: boolean) => void
  updateXhttpMeta: (key: string, value: unknown) => void
  updateXhttpMetaBatch: (updates: Record<string, unknown>) => void
}

type XhttpViewProps = { model: XhttpSettingsModel }

// Predefined sessionIDTable aliases recognized by Xray 26.6.22+.
const SESSION_ID_TABLE_PRESETS = ['ALPHABET', 'Alphabet', 'BASE36', 'Base62', 'HEX', 'alphabet', 'base36', 'hex', 'number']

function XhttpInboundPadding({ model }: XhttpViewProps) {
  const { t, updateXhttpMeta, updateXhttpMetaBatch, xPaddingObfsEnabled, xhttpExtra } = model
  return (
    <div className="space-y-3 rounded-lg border px-3 py-2 sm:col-span-2">
    <div className="flex items-center justify-between">
      <FormLabel className="text-xs font-medium">{t('hostsDialog.xhttp.xPaddingObfsMode', { defaultValue: 'X-Padding Obfs Mode' })}</FormLabel>
      <Switch
        checked={xPaddingObfsEnabled}
        onCheckedChange={checked => {
          const updates: Record<string, unknown> = { xpaddingobfsmode: checked }
          const defaultBytes = checked ? xhttpDefaultPaddingBytes(xhttpExtra) : undefined
          if (defaultBytes !== undefined) updates.xpaddingbytes = defaultBytes
          updateXhttpMetaBatch(updates)
        }}
      />
    </div>

    {xPaddingObfsEnabled && (
      <div className="grid gap-3 sm:grid-cols-2">
        <FormItem>
          <FormLabel className="text-xs font-medium">{t('hostsDialog.xhttp.xPaddingBytes', { defaultValue: 'X-Padding Bytes' })}</FormLabel>
          <FormControl>
            <Input
              dir="ltr"
              className="h-10 text-xs"
              value={String(getTransportMetaValue(xhttpExtra, 'xpaddingbytes') ?? '')}
              onChange={e => updateXhttpMeta('xpaddingbytes', e.target.value)}
            />
          </FormControl>
        </FormItem>

        <FormItem>
          <FormLabel className="text-xs font-medium">{t('hostsDialog.xhttp.xPaddingKey', { defaultValue: 'X-Padding Key' })}</FormLabel>
          <FormControl>
            <Input
              dir="ltr"
              className="h-10 text-xs"
              value={String(getTransportMetaValue(xhttpExtra, 'xpaddingkey') ?? '')}
              onChange={e => updateXhttpMeta('xpaddingkey', e.target.value)}
            />
          </FormControl>
        </FormItem>

        <FormItem>
          <FormLabel className="text-xs font-medium">{t('hostsDialog.xhttp.xPaddingHeader', { defaultValue: 'X-Padding Header' })}</FormLabel>
          <FormControl>
            <Input
              dir="ltr"
              className="h-10 text-xs"
              value={String(getTransportMetaValue(xhttpExtra, 'xpaddingheader') ?? '')}
              onChange={e => updateXhttpMeta('xpaddingheader', e.target.value)}
            />
          </FormControl>
        </FormItem>

        <FormItem>
          <FormLabel className="text-xs font-medium">{t('hostsDialog.xhttp.xPaddingPlacement', { defaultValue: 'X-Padding Placement' })}</FormLabel>
          <Select
            value={String(getTransportMetaValue(xhttpExtra, 'xpaddingplacement') ?? '__default')}
            onValueChange={v => updateXhttpMeta('xpaddingplacement', v === '__default' ? '' : v)}
          >
            <FormControl>
              <SelectTrigger className="h-10">
                <SelectValue />
              </SelectTrigger>
            </FormControl>
            <SelectContent>
              <SelectItem value="__default">{t('coreEditor.parityUi.selectDefault', { defaultValue: 'Default' })}</SelectItem>
              <SelectItem value="queryInHeader">queryInHeader</SelectItem>
              <SelectItem value="query">query</SelectItem>
              <SelectItem value="header">header</SelectItem>
              <SelectItem value="cookie">cookie</SelectItem>
            </SelectContent>
          </Select>
        </FormItem>

        <FormItem>
          <FormLabel className="text-xs font-medium">{t('hostsDialog.xhttp.xPaddingMethod', { defaultValue: 'X-Padding Method' })}</FormLabel>
          <Select
            value={String(getTransportMetaValue(xhttpExtra, 'xpaddingmethod') ?? '__default')}
            onValueChange={v => updateXhttpMeta('xpaddingmethod', v === '__default' ? '' : v)}
          >
            <FormControl>
              <SelectTrigger className="h-10">
                <SelectValue />
              </SelectTrigger>
            </FormControl>
            <SelectContent>
              <SelectItem value="__default">{t('coreEditor.parityUi.selectDefault', { defaultValue: 'Default' })}</SelectItem>
              <SelectItem value="repeat-x">repeat-x</SelectItem>
              <SelectItem value="tokenish">tokenish</SelectItem>
            </SelectContent>
          </Select>
        </FormItem>
      </div>
    )}
  </div>
  )
}

function XhttpInboundSessionLocation({ model }: XhttpViewProps) {
  const { t, updateXhttpMetaBatch, xhttpExtra } = model
  const sessionPlacementValue = String(getTransportMetaValue(xhttpExtra, 'sessionidplacement') ?? getTransportMetaValue(xhttpExtra, 'sessionplacement') ?? '')
  const sessionKeyValue = String(getTransportMetaValue(xhttpExtra, 'sessionidkey') ?? getTransportMetaValue(xhttpExtra, 'sessionkey') ?? '')
  const placementKey = 'sessionidplacement'
  const placementOtherKey = 'sessionplacement'
  const keyKey = 'sessionidkey'
  const keyOtherKey = 'sessionkey'
  return (
    <div className="grid gap-3 sm:col-span-2 sm:grid-cols-2">
      <FormItem>
        <FormLabel className="text-xs font-medium">{t('hostsDialog.xhttp.sessionPlacement', { defaultValue: 'Session Placement' })}</FormLabel>
        <Select
          value={sessionPlacementValue === '' ? '__default' : sessionPlacementValue}
          onValueChange={v => {
            const value = v === '__default' ? '' : v
            updateXhttpMetaBatch({ [placementKey]: value, [placementOtherKey]: undefined })
          }}
        >
          <FormControl>
            <SelectTrigger className="h-10">
              <SelectValue />
            </SelectTrigger>
          </FormControl>
          <SelectContent>
            <SelectItem value="__default">{t('coreEditor.parityUi.selectDefault', { defaultValue: 'Default' })}</SelectItem>
            <SelectItem value="path">path</SelectItem>
            <SelectItem value="header">header</SelectItem>
            <SelectItem value="cookie">cookie</SelectItem>
            <SelectItem value="query">query</SelectItem>
          </SelectContent>
        </Select>
      </FormItem>

      <FormItem>
        <FormLabel className="text-xs font-medium">{t('hostsDialog.xhttp.sessionKey', { defaultValue: 'Session Key' })}</FormLabel>
        <FormControl>
          <Input dir="ltr" className="h-10 text-xs" value={sessionKeyValue} onChange={e => updateXhttpMetaBatch({ [keyKey]: e.target.value, [keyOtherKey]: undefined })} />
        </FormControl>
      </FormItem>
    </div>
  )
}

function XhttpInboundSessionTable({ model }: XhttpViewProps) {
  const { t, sessionIdTableCustomMode, setSessionIdTableCustomMode, updateXhttpMeta, xhttpExtra } = model
  const sessionIdTableValue = String(getTransportMetaValue(xhttpExtra, 'sessionidtable') ?? '')
  const isPresetTable = SESSION_ID_TABLE_PRESETS.includes(sessionIdTableValue)
  const showCustomTable = sessionIdTableCustomMode || (sessionIdTableValue !== '' && !isPresetTable)
  const tableSelectValue = showCustomTable ? '__custom' : sessionIdTableValue === '' ? '__default' : sessionIdTableValue
  const sessionIdLengthValue = String(getTransportMetaValue(xhttpExtra, 'sessionidlength') ?? '')
  return (
    <div className="space-y-3 rounded-lg border px-3 py-2 sm:col-span-2">
      <div className="grid gap-3 sm:grid-cols-2">
        <FormItem>
          <FormLabel className="text-xs font-medium">{t('hostsDialog.xhttp.sessionIdTable', { defaultValue: 'Session ID Table' })}</FormLabel>
          <Select
            value={tableSelectValue}
            onValueChange={v => {
              if (v === '__default') {
                setSessionIdTableCustomMode(false)
                updateXhttpMeta('sessionidtable', undefined)
              } else if (v === '__custom') {
                setSessionIdTableCustomMode(true)
                updateXhttpMeta('sessionidtable', '')
              } else {
                setSessionIdTableCustomMode(false)
                updateXhttpMeta('sessionidtable', v)
              }
            }}
          >
            <FormControl>
              <SelectTrigger className="h-10">
                <SelectValue />
              </SelectTrigger>
            </FormControl>
            <SelectContent>
              <SelectItem value="__default">{t('coreEditor.parityUi.selectDefault', { defaultValue: 'Default' })}</SelectItem>
              {SESSION_ID_TABLE_PRESETS.map(preset => (
                <SelectItem key={preset} value={preset}>
                  {preset}
                </SelectItem>
              ))}
              <SelectItem value="__custom">{t('hostsDialog.xhttp.customValue', { defaultValue: 'Custom' })}</SelectItem>
            </SelectContent>
          </Select>
          {showCustomTable && (
            <FormControl>
              <Input
                className="mt-2 h-10 text-xs"
                dir="ltr"
                value={sessionIdTableValue}
                onChange={e => updateXhttpMeta('sessionidtable', e.target.value)}
                placeholder={t('hostsDialog.xhttp.sessionIdTableCustomPlaceholder', { defaultValue: 'Enter custom characters (ASCII)' })}
              />
            </FormControl>
          )}
        </FormItem>

        <FormItem>
          <FormLabel className="text-xs font-medium">{t('hostsDialog.xhttp.sessionIdLength', { defaultValue: 'Session ID Length' })}</FormLabel>
          <FormControl>
            <Input
              dir="ltr"
              className="h-10 text-xs"
              value={sessionIdLengthValue}
              onChange={e => updateXhttpMeta('sessionidlength', e.target.value)}
              placeholder={t('hostsDialog.xhttp.sessionIdLengthPlaceholder', { defaultValue: 'e.g. 22-22' })}
            />
          </FormControl>
        </FormItem>
      </div>
    </div>
  )
}

export function XhttpInboundSettings({ model }: XhttpViewProps) {
  return (
    <>
      <XhttpInboundPadding model={model} />
      <XhttpInboundSessionLocation model={model} />
      <XhttpInboundSessionTable model={model} />
    </>
  )
}
