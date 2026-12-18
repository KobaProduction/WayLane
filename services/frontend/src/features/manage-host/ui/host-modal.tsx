import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { Accordion } from '@/shared/ui/accordion'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { Form } from '@/shared/ui/form'
import { LoaderButton } from '@/shared/ui/loader-button'
import { ExternalLink, Loader2, Pencil, ListTodo } from 'lucide-react'
import type { HostModalProps } from '../model/host-modal-model'
import { useHostAccordion } from '../model/use-host-accordion'
import { useDefaultHostForm, useHostInbound } from '../model/use-host-inbound'
import { useHostTransportTargets, useXrayHostTemplates } from '../model/use-host-modal-data'
import { useHostModalSubmit } from '../model/host-modal-payload'
import { HostAddressFields, HostInboundField, HostStatusField, HostTemplateField } from './host-identity-fields'
import { HostCamouflageFields } from './host-camouflage-fields'
import { HostWireguardFields } from './host-wireguard-fields'
import { HostNetworkFields } from './host-network-fields'
import { HostSecurityFields } from './host-security-fields'
import { HostTransportFields } from './host-transport-fields'
import { HostMuxFields } from './host-mux-fields'
import { HostRoutingFields } from './host-routing-fields'

export default function HostModal({ isDialogOpen, onOpenChange, onSubmit, editingHost, form, inboundDetails, isLoadingInbounds = false }: HostModalProps) {
  const { t } = useTranslation()
  const resetForm = useDefaultHostForm(form, isDialogOpen, editingHost)
  const { inbounds, resolvedHostMode, setResolvedHostMode, isInboundModeResolved, isWireGuardInbound } = useHostInbound(form, isDialogOpen, editingHost, inboundDetails, isLoadingInbounds)
  const { openSection, wireguardOpenSection, handleAccordionChange, handleWireguardAccordionChange, isTransportOpen, resetAccordion } = useHostAccordion(isDialogOpen, resolvedHostMode)
  const { hosts, isLoadingHosts } = useHostTransportTargets(isDialogOpen, isTransportOpen)
  const templates = useXrayHostTemplates(isDialogOpen)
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
    <Dialog open={isDialogOpen} onOpenChange={handleModalOpenChange}>
      <DialogContent className="h-auto w-full max-w-2xl" onOpenAutoFocus={e => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {editingHost ? <Pencil className="h-5 w-5" /> : <ListTodo className="h-5 w-5" />}
            <span>{editingHost ? t('editHost.title') : t('hostsDialog.addHost')}</span>
          </DialogTitle>
          <DialogDescription className="sr-only">Modify the host settings below</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(handleSubmit)} className="space-y-4">
            <div className="-mr-4 max-h-[80dvh] space-y-4 overflow-y-auto px-2 pr-4 sm:max-h-[75dvh]">
              <HostInboundField form={form} inbounds={inbounds} isLoadingInbounds={isLoadingInbounds} />
              <HostTemplateField form={form} templates={templates} />
              <HostStatusField form={form} />
              <HostAddressFields form={form} />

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
              {isInboundModeResolved && !shouldRenderWireGuardLayout && <p className="space-y-1 border-t pt-3 text-sm">
                <Link to="/subscriptions/hosts/balancers" target="_blank" rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 underline underline-offset-2">
                  {t('hostBalancer.openFromHost')} <ExternalLink aria-hidden="true" className="size-3.5" />
                </Link>
                <span className="text-muted-foreground block">{t('hostBalancer.description')}</span>
              </p>}
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => handleModalOpenChange(false)}>
                {t('cancel')}
              </Button>
              <LoaderButton type="submit" disabled={form.formState.isSubmitting} isLoading={form.formState.isSubmitting} loadingText={editingHost ? t('modifying') : t('creating')}>
                {editingHost ? t('modify') : t('create')}
              </LoaderButton>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
