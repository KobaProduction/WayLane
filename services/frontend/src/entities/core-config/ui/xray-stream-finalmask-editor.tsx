import { useForm, FormProvider } from 'react-hook-form'
import { Switch } from '@/shared/ui/switch'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/shared/ui/tabs'
import { SlidersHorizontal } from 'lucide-react'
import { useEffect } from 'react'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { TcpLayersForm, UdpLayersForm } from './xray-stream-finalmask-layers'
import { QuicParamsForm } from './xray-stream-finalmask-quic'
import { hasFinalmaskContent, pruneFinalmask } from './xray-stream-finalmask-state'

export interface XrayStreamFinalmaskFieldsProps {
  value: Record<string, any> | undefined
  onChange: (next: Record<string, any> | undefined) => void
  t: (key: string, opts?: Record<string, unknown>) => string
  allowClientOnlyMasks?: boolean
}

export function XrayStreamFinalmaskFields({ value, onChange, allowClientOnlyMasks = true }: XrayStreamFinalmaskFieldsProps) {
  const dir = useDirDetection()

  const form = useForm<any>({
    defaultValues: value || {
      tcp: [],
      udp: [],
      quicParams: {},
    },
  })

  // Sync external value changes into form state without disrupting active typing focus
  useEffect(() => {
    const currentFormValues = form.getValues()
    const nextPruned = pruneFinalmask(currentFormValues)
    const currentPruned = pruneFinalmask(value)
    if (JSON.stringify(currentPruned) !== JSON.stringify(nextPruned)) {
      form.reset(
        value || {
          tcp: [],
          udp: [],
          quicParams: {},
        },
      )
    }
  }, [value, form])

  const watched = form.watch()
  useEffect(() => {
    const nextPruned = pruneFinalmask(watched)
    const currentPruned = pruneFinalmask(value)
    if (JSON.stringify(nextPruned) !== JSON.stringify(currentPruned)) {
      onChange(nextPruned)
    }
  }, [watched, onChange, value])

  return (
    <FormProvider {...form}>
      <Tabs dir={dir} defaultValue="tcp" className="w-full">
        <TabsList className="mb-4 grid w-full grid-cols-3">
          <TabsTrigger value="tcp">TCP</TabsTrigger>
          <TabsTrigger value="udp">UDP</TabsTrigger>
          <TabsTrigger value="quic">QUIC</TabsTrigger>
        </TabsList>

        <TabsContent dir={dir} value="tcp">
          <TcpLayersForm form={form} />
        </TabsContent>

        <TabsContent dir={dir} value="udp">
          <UdpLayersForm form={form} allowClientOnlyMasks={allowClientOnlyMasks} />
        </TabsContent>

        <TabsContent dir={dir} value="quic">
          <QuicParamsForm form={form} />
        </TabsContent>
      </Tabs>
    </FormProvider>
  )
}

export interface XrayStreamFinalmaskAccordionProps {
  accordionItemClassName: string
  value: Record<string, any> | undefined
  onChange: (next: Record<string, any> | undefined) => void
  t: (key: string, opts?: Record<string, unknown>) => string
}

export function XrayStreamFinalmaskInboundAccordion({ accordionItemClassName, value, onChange, t }: XrayStreamFinalmaskAccordionProps) {
  const enabled = value !== undefined && value !== null
  const configured = hasFinalmaskContent(value)

  return (
    <Accordion type="single" collapsible className="mt-0! sm:col-span-2">
      <AccordionItem value="finalmask" className={accordionItemClassName}>
        <AccordionTrigger>
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="text-muted-foreground h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>{t('hostsDialog.finalmask.title', { defaultValue: 'FinalMask Settings' })}</span>
            {configured && <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 text-[10px] font-medium">{t('enabled', { defaultValue: 'on' })}</span>}
          </div>
        </AccordionTrigger>
        <AccordionContent className="space-y-4 pt-0 pb-3">
          <div className="flex items-center justify-between gap-3 rounded-md border p-3">
            <div className="min-w-0 space-y-1">
              <p className="text-xs font-medium">{t('enabled', { defaultValue: 'Enabled' })}</p>
            </div>
            <Switch
              checked={enabled}
              onCheckedChange={checked => {
                onChange(checked ? { tcp: [], udp: [], quicParams: {} } : undefined)
              }}
            />
          </div>
          {enabled && <XrayStreamFinalmaskFields value={value} onChange={onChange} t={t} />}
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  )
}
