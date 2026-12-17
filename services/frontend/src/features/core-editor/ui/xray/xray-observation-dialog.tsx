
import { StringTagPicker } from '@/shared/ui/string-tag-picker'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Label } from '@/shared/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Switch } from '@/shared/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/shared/ui/tooltip'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { useTranslation } from 'react-i18next'
import { cn } from '@/shared/lib/utils'
import { Eye } from 'lucide-react'
import type { XrayBalancerEditor } from '../../model/use-xray-balancer-editor'
import {
  parseOptionalNumber, readBooleanProperty, readJsonObject, readNumberProperty, readStringArrayProperty, readStringProperty,
  type ObservationTab,
} from '../../model/use-xray-observation-draft'

type ObservationPart = { editor: XrayBalancerEditor }

interface SourceCardProps {
  title: string
  hint: string
  checked: boolean
  disabledReason?: string | null
  unavailable?: boolean
  onChange: (enabled: boolean) => void
}

function ObservationSourceCard({ title, hint, checked, disabledReason, unavailable, onChange }: SourceCardProps) {
  return (
    <div className={cn(
      'border-border/70 bg-background/60 flex min-w-0 items-start justify-between gap-3 rounded-md border px-3 py-3 text-start',
      checked && 'border-primary/30 bg-primary/5',
      unavailable && 'opacity-70',
    )}>
      <div className="min-w-0">
        <Label className="text-xs font-medium">{title}</Label>
        <p className="text-muted-foreground mt-1 text-xs leading-relaxed">{hint}</p>
      </div>
      {disabledReason ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="mt-0.5 shrink-0"><Switch checked={checked} disabled onCheckedChange={() => {}} /></span>
          </TooltipTrigger>
          <TooltipContent side="top" className="max-w-xs text-xs">{disabledReason}</TooltipContent>
        </Tooltip>
      ) : <Switch className="mt-0.5 shrink-0" checked={checked} onCheckedChange={onChange} />}
    </div>
  )
}

function ObservationSources({ editor }: ObservationPart) {
  const { t } = useTranslation()
  const observation = editor.observation
  return (
    <TooltipProvider delayDuration={200}>
      <div className="grid gap-3 text-start sm:grid-cols-2">
        <ObservationSourceCard
          title={t('coreEditor.balancer.observatory', { defaultValue: 'Observatory' })}
          hint={t('coreEditor.balancer.observatoryHint', { defaultValue: 'Fixed-interval background HTTP probes.' })}
          checked={observation.draftObservatory !== undefined}
          disabledReason={observation.observatorySwitchDisabledReason}
          unavailable={!!observation.observatoryDisabledReason}
          onChange={checked => observation.setEnabled('observatory', checked)}
        />
        <ObservationSourceCard
          title={t('coreEditor.balancer.burstObservatory', { defaultValue: 'Burst observatory' })}
          hint={t('coreEditor.balancer.burstObservatoryHint', { defaultValue: 'Randomized probes configured through pingConfig.' })}
          checked={observation.draftBurstObservatory !== undefined}
          disabledReason={observation.burstObservatorySwitchDisabledReason}
          onChange={checked => observation.setEnabled('burstObservatory', checked)}
        />
      </div>
    </TooltipProvider>
  )
}

function ObservatoryTab({ editor }: ObservationPart) {
  const { t } = useTranslation()
  const { profileTagOptions } = editor
  const { draftObservatory, patchTopLevelObject } = editor.observation
  if (!draftObservatory) return null
  return (
    <TabsContent value="observatory" className="mt-4 space-y-3 text-start">
      <div className="flex min-w-0 flex-col gap-2.5">
        <Label className="text-xs font-medium">{t('coreEditor.balancer.subjectSelector', { defaultValue: 'Subject selector' })}</Label>
        <StringTagPicker
          mode="multi"
          options={profileTagOptions.outboundTags}
          valueMulti={readStringArrayProperty(draftObservatory, 'subjectSelector')}
          onChangeMulti={next => patchTopLevelObject('observatory', { subjectSelector: next })}
          placeholder={t('coreEditor.balancer.subjectSelectorPlaceholder', {
            defaultValue: 'Select outbound tag prefixes...',
          })}
          clearAllLabel={t('coreEditor.balancer.clearSelectors', { defaultValue: 'Clear all' })}
          addButtonLabel={t('coreEditor.balancer.addOutboundTag', { defaultValue: 'Add tag' })}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-2.5">
          <Label className="text-xs font-medium">{t('coreEditor.balancer.observation.probeURL', { defaultValue: 'Probe URL' })}</Label>
          <Input
            dir="ltr"
            className="h-9 font-mono text-xs"
            value={readStringProperty(draftObservatory, 'probeURL', 'probeUrl')}
            onChange={e => patchTopLevelObject('observatory', { probeURL: e.target.value.trim() || undefined, probeUrl: undefined })}
            placeholder="https://www.google.com/generate_204"
          />
        </div>
        <div className="flex min-w-0 flex-col gap-2.5">
          <Label className="text-xs font-medium">{t('coreEditor.balancer.observation.probeInterval', { defaultValue: 'Probe interval' })}</Label>
          <Input
            dir="ltr"
            className="h-9 font-mono text-xs"
            value={readStringProperty(draftObservatory, 'probeInterval')}
            onChange={e => patchTopLevelObject('observatory', { probeInterval: e.target.value.trim() || undefined })}
            placeholder="10m"
          />
        </div>
        <div className="border-border/70 bg-background/60 flex min-w-0 items-center justify-between gap-3 rounded-md border px-3 py-2 sm:col-span-2">
          <Label className="min-w-0 text-xs font-medium">{t('coreEditor.balancer.observation.enableConcurrency', { defaultValue: 'Enable concurrency' })}</Label>
          <Switch checked={readBooleanProperty(draftObservatory, 'enableConcurrency')} onCheckedChange={checked => patchTopLevelObject('observatory', { enableConcurrency: checked })} />
        </div>
      </div>
    </TabsContent>
  )
}

function BurstObservatoryTab({ editor }: ObservationPart) {
  const { t } = useTranslation()
  const { profileTagOptions } = editor
  const { draftBurstObservatory, patchTopLevelObject, patchBurstPingConfig } = editor.observation
  if (!draftBurstObservatory) return null
  const pingConfig = readJsonObject(draftBurstObservatory.pingConfig)
  return (
    <TabsContent value="burstObservatory" className="mt-4 space-y-3 text-start">
      <div className="flex min-w-0 flex-col gap-2.5">
        <Label className="text-xs font-medium">{t('coreEditor.balancer.subjectSelector', { defaultValue: 'Subject selector' })}</Label>
        <StringTagPicker
          mode="multi"
          options={profileTagOptions.outboundTags}
          valueMulti={readStringArrayProperty(draftBurstObservatory, 'subjectSelector')}
          onChangeMulti={next => patchTopLevelObject('burstObservatory', { subjectSelector: next })}
          placeholder={t('coreEditor.balancer.subjectSelectorPlaceholder', {
            defaultValue: 'Select outbound tag prefixes...',
          })}
          clearAllLabel={t('coreEditor.balancer.clearSelectors', { defaultValue: 'Clear all' })}
          addButtonLabel={t('coreEditor.balancer.addOutboundTag', { defaultValue: 'Add tag' })}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-2.5 sm:col-span-2">
          <Label className="text-xs font-medium">{t('coreEditor.balancer.observation.destination', { defaultValue: 'Destination' })}</Label>
          <Input
            dir="ltr"
            className="h-9 font-mono text-xs"
            value={readStringProperty(pingConfig, 'destination')}
            onChange={e => patchBurstPingConfig({ destination: e.target.value.trim() || undefined })}
            placeholder="https://www.google.com/generate_204"
          />
        </div>
        <div className="flex min-w-0 flex-col gap-2.5 sm:col-span-2">
          <Label className="text-xs font-medium">{t('coreEditor.balancer.observation.connectivity', { defaultValue: 'Connectivity' })}</Label>
          <Input
            dir="ltr"
            className="h-9 font-mono text-xs"
            value={readStringProperty(pingConfig, 'connectivity')}
            onChange={e => patchBurstPingConfig({ connectivity: e.target.value.trim() })}
            placeholder="https://www.google.com/generate_204"
          />
        </div>
        <div className="flex min-w-0 flex-col gap-2.5">
          <Label className="text-xs font-medium">{t('coreEditor.balancer.observation.interval', { defaultValue: 'Interval' })}</Label>
          <Input
            dir="ltr"
            className="h-9 font-mono text-xs"
            value={readStringProperty(pingConfig, 'interval')}
            onChange={e => patchBurstPingConfig({ interval: e.target.value.trim() || undefined })}
            placeholder="1m"
          />
        </div>
        <div className="flex min-w-0 flex-col gap-2.5">
          <Label className="text-xs font-medium">{t('coreEditor.balancer.observation.timeout', { defaultValue: 'Timeout' })}</Label>
          <Input
            dir="ltr"
            className="h-9 font-mono text-xs"
            value={readStringProperty(pingConfig, 'timeout')}
            onChange={e => patchBurstPingConfig({ timeout: e.target.value.trim() || undefined })}
            placeholder="5s"
          />
        </div>
        <div className="flex min-w-0 flex-col gap-2.5">
          <Label className="text-xs font-medium">{t('coreEditor.balancer.observation.sampling', { defaultValue: 'Sampling' })}</Label>
          <Input
            dir="ltr"
            inputMode="numeric"
            className="h-9 font-mono text-xs"
            value={readNumberProperty(pingConfig, 'sampling')}
            onChange={e => patchBurstPingConfig({ sampling: parseOptionalNumber(e.target.value) })}
            placeholder="10"
          />
        </div>
        <div className="flex min-w-0 flex-col gap-2.5">
          <Label className="text-xs font-medium">{t('coreEditor.balancer.observation.httpMethod', { defaultValue: 'HTTP method' })}</Label>
          <Select value={readStringProperty(pingConfig, 'httpMethod') || 'HEAD'} onValueChange={value => patchBurstPingConfig({ httpMethod: value })}>
            <SelectTrigger className="h-9" dir="ltr">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {['HEAD', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].map(method => (
                <SelectItem key={method} value={method}>
                  {method}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
    </TabsContent>
  )
}

function ObservationSettings({ editor }: ObservationPart) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const { draftObservationEnabled, activeObservationTab, setObservationTab, draftObservatory, draftBurstObservatory } = editor.observation
  if (!draftObservationEnabled) {
    return (
      <div className="border-border text-muted-foreground rounded-md border border-dashed px-3 py-4 text-xs">
        {t('coreEditor.balancer.noObservationSources', {
          defaultValue: 'Enable an observation source here when using leastPing or leastLoad, or when random/roundRobin should filter unavailable outbounds.',
        })}
      </div>
    )
  }
  return (
    <Tabs dir={dir} value={activeObservationTab} onValueChange={value => setObservationTab(value as ObservationTab)} className="min-w-0 text-start">
      <TabsList dir={dir} className="mx-auto grid w-full grid-cols-2 sm:w-[420px]">
        <TabsTrigger value="observatory" disabled={draftObservatory === undefined}>
          {t('coreEditor.balancer.observatory', { defaultValue: 'Observatory' })}
        </TabsTrigger>
        <TabsTrigger value="burstObservatory" disabled={draftBurstObservatory === undefined}>
          {t('coreEditor.balancer.burstObservatory', { defaultValue: 'Burst observatory' })}
        </TabsTrigger>
      </TabsList>
      <ObservatoryTab editor={editor} />
      <BurstObservatoryTab editor={editor} />
    </Tabs>
  )
}

export function XrayObservationDialog({ editor }: ObservationPart) {
  const { t } = useTranslation()
  const { observationDialogOpen, handleObservationDialogOpenChange, commitObservationDraft } = editor.observation
  return (
    <CoreEditorFormDialog
      isDialogOpen={observationDialogOpen}
      onOpenChange={handleObservationDialogOpenChange}
      leadingIcon={<Eye className="h-5 w-5 shrink-0" />}
      title={t('coreEditor.balancer.observationSources', { defaultValue: 'Observation sources' })}
      size="md"
      inlinePersistValidation={false}
      footerExtra={
        <Button type="button" className="sm:min-w-[88px]" onClick={commitObservationDraft}>
          {t('modify')}
        </Button>
      }
    >
      <ObservationSources editor={editor} />
      <ObservationSettings editor={editor} />
    </CoreEditorFormDialog>
  )
}
