import { useTranslation } from 'react-i18next'
import { Accordion } from '@/shared/ui/accordion'
import { Form } from '@/shared/ui/form'
import { HostEditorDialog } from '@/entities/host'
import { Loader2 } from 'lucide-react'
import type { HostModalProps } from '../model/host-modal-model'
import { useHostAccordion } from '../model/use-host-accordion'
import { useDefaultHostForm, useHostInbound } from '../model/use-host-inbound'
import { useHostTransportTargets } from '../model/use-host-modal-data'
import { useHostModalSubmit } from '../model/host-modal-payload'
import { HostAddressFields, HostVisibilityField, HostInboundField, HostStatusField } from './host-identity-fields'
import { HostCamouflageFields } from './host-camouflage-fields'
import { HostWireguardFields } from './host-wireguard-fields'
import { HostNetworkFields } from './host-network-fields'
import { HostSecurityFields } from './host-security-fields'
import { HostTransportFields } from './host-transport-fields'
import { HostMuxFields } from './host-mux-fields'
import { HostRoutingFields } from './host-routing-fields'

export default function HostModal({ isDialogOpen, onOpenChange, onSubmit, editingHost = false, form, inboundDetails, isLoadingInbounds = false }: HostModalProps) {
  const { t } = useTranslation()
  const resetForm = useDefaultHostForm(form, isDialogOpen, editingHost)
  const { inbounds, selectedInboundTag, resolvedHostMode, setResolvedHostMode, isInboundModeResolved, isWireGuardInbound } = useHostInbound(form, isDialogOpen, editingHost, inboundDetails, isLoadingInbounds)
  const { openSection, wireguardOpenSection, handleAccordionChange, handleWireguardAccordionChange, isTransportOpen, resetAccordion } = useHostAccordion(isDialogOpen, resolvedHostMode)
  const { hosts, isLoadingHosts } = useHostTransportTargets(isDialogOpen, isTransportOpen)
  const shouldRenderWireGuardLayout = resolvedHostMode === 'wireguard'
  const xPaddingObfsEnabled = form.watch('transport_settings.xhttp_settings.x_padding_obfs_mode') === true
  const selectedFingerprint = form.watch('fingerprint')
  function handleModalOpenChange(open: boolean) {
    if (!open) {
      resetAccordion()
      setResolvedHostMode('xray')
      resetForm()
    }
    onOpenChange(open)
  }
  const handleSubmit = useHostModalSubmit(onSubmit, isWireGuardInbound, () => handleModalOpenChange(false))

  return (
    <Form {...form}>
      <HostEditorDialog kind="classic" editing={editingHost} open={isDialogOpen} onClose={() => handleModalOpenChange(false)}
        onSubmit={form.handleSubmit(handleSubmit)} saving={form.formState.isSubmitting} valid={inbounds.includes(selectedInboundTag)}>
        <HostInboundField form={form} inbounds={inbounds} isLoadingInbounds={isLoadingInbounds} />
        <HostStatusField form={form} />
        <HostAddressFields form={form} />
        <HostVisibilityField form={form} />

        {!isInboundModeResolved ? (
          <div className="mb-6 rounded-sm border px-4 py-6">
            <div className="text-muted-foreground flex items-center gap-2 text-sm">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{t('loading', { defaultValue: 'Loading...' })}</span>
            </div>
          </div>
        ) : shouldRenderWireGuardLayout ? (
          <Accordion type="single" collapsible value={wireguardOpenSection} onValueChange={handleWireguardAccordionChange} className="!mt-0 mb-6 flex w-full flex-col gap-y-6">
            <HostWireguardFields form={form} />
            <HostCamouflageFields form={form} />
          </Accordion>
        ) : (
          <Accordion type="single" collapsible value={openSection} onValueChange={handleAccordionChange} className="!mt-0 mb-6 flex w-full flex-col gap-y-6">
            <HostNetworkFields form={form} />

            <HostSecurityFields form={form} selectedFingerprint={selectedFingerprint} />

            <HostTransportFields form={form} isDialogOpen={isDialogOpen} hosts={hosts} isLoadingHosts={isLoadingHosts} xPaddingObfsEnabled={xPaddingObfsEnabled} />
            <HostCamouflageFields form={form} />
            <HostMuxFields form={form} />
            <HostRoutingFields form={form} />
          </Accordion>
        )}
      </HostEditorDialog>
    </Form>
  )
}
