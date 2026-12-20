import { KeyRound } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { SHADOWSOCKS_PASSWORD_GENERATION_METHODS } from '@/entities/core-config'
import { Button } from '@/shared/ui/button'
import { CopyButton } from '@/shared/ui/copy-button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { useCoreKeyTools, type KeyTool } from '../../model/use-core-key-tools'
import { VlessAdvancedGenerationModal } from '../shared/vless-advanced-generation-modal'

const labels = {
  reality: 'generateKeyPair', shortId: 'generateShortId', wireGuard: 'generateWireGuardKeyPair',
  mldsa65: 'generateMldsa65', vless: 'generateVLESSEncryption',
}
const tools: KeyTool[] = ['reality', 'shortId', 'mldsa65', 'wireGuard', 'vless', ...SHADOWSOCKS_PASSWORD_GENERATION_METHODS]

function KeyField({ field, value }: { field: string; value: string }) {
  const { t } = useTranslation()
  return <div className="min-w-0 space-y-1">
    <p className="text-muted-foreground text-xs">{t('coreConfigModal.' + field)}</p>
    <div dir="ltr" className="flex items-center gap-2">
      <code className="min-w-0 flex-1 overflow-x-auto rounded-md border p-2 whitespace-nowrap">{value}</code>
      <CopyButton value={value} copiedMessage={'coreConfigModal.' + field + 'Copied'}
        defaultMessage={'coreConfigModal.copy' + field[0].toUpperCase() + field.slice(1)} />
    </div>
  </div>
}

export function CoreKeyTools() {
  const { t } = useTranslation()
  const keys = useCoreKeyTools()
  const { current, fields, pending } = keys
  const label = (tool: KeyTool) => tool in labels
    ? (tool === 'reality' ? 'REALITY · ' : '') + t('coreConfigModal.' + labels[tool as keyof typeof labels])
    : 'Shadowsocks · ' + tool
  return <>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" size="sm" variant="outline" disabled={pending}>
          <KeyRound className="size-4" />{t('coreEditor.keyTools')}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {tools.map(tool => <DropdownMenuItem key={tool} onSelect={() => void keys.open(tool)}>{label(tool)}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
    {keys.editing && <VlessAdvancedGenerationModal open onOpenChange={keys.setEditing} seedOptions={keys.vless?.result.options}
      seedVariant={keys.vless?.variant} onSuccess={keys.acceptVless} />}
    {current && fields && <Dialog open onOpenChange={open => { if (!open && !pending) keys.close() }}>
      <DialogContent showCloseButton={false} className="max-h-[90vh] min-w-0 overflow-y-auto" aria-describedby={undefined}>
        <DialogHeader><DialogTitle>{label(current)}</DialogTitle></DialogHeader>
        {Object.entries(fields).map(([field, value]) => <KeyField key={field} field={field} value={value} />)}
        {current === 'mldsa65' && <p className="text-muted-foreground text-xs">{t('coreConfigModal.mldsa65DestCertHint')}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={() => void keys.open(current, true)}>{t('coreConfigModal.regenerate')}</Button>
          <Button disabled={pending} onClick={keys.close}>{t('close')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>}
  </>
}
