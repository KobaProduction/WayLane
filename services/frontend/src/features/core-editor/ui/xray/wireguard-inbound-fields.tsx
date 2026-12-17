import { CopyButton } from '@/shared/ui/copy-button'
import { StringArrayPopoverInput } from '@/shared/ui/string-array-popover-input'
import { FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Label } from '@/shared/ui/label'
import { LoaderButton } from '@/shared/ui/loader-button'
import { PasswordInput } from '@/shared/ui/password-input'
import {
  classifyWireguardAddresses,
  deriveWireguardPublicKey,
  parseWireguardMtuInput,
  parseWireguardReservedInput,
  WIREGUARD_DEFAULT_MTU,
  wireguardInboundAddresses,
} from '../../lib/wireguard-xray-fields'
import { generateWireGuardKeyPair } from '@/entities/core-config'
import type { Inbound } from '@waylane/xray-config-kit'
import type { TFunction } from 'i18next'
import { useId, useMemo } from 'react'
import type { ControllerRenderProps, UseFormReturn } from 'react-hook-form'
import { toast } from 'sonner'

export interface WireguardInboundFieldsProps {
  inbound: Inbound
  form: UseFormReturn<Record<string, string>>
  patchInbound: (patch: Partial<Inbound>) => void
  t: TFunction
}

type WireGuardInboundOptions = Pick<WireguardInboundFieldsProps, 'form' | 'patchInbound' | 't'>

function WireGuardSecretField({ form, patchInbound, t }: WireGuardInboundOptions) {
  const generate = () => {
    const keyPair = generateWireGuardKeyPair()
    form.setValue('wgSecretKey', keyPair.privateKey)
    patchInbound({ secretKey: keyPair.privateKey } as Partial<Inbound>)
    toast.success(t('coreConfigModal.wireguardKeyPairGenerated', { defaultValue: 'WireGuard keypair generated' }))
  }
  return <FormField control={form.control} name="wgSecretKey" render={({ field, fieldState }) => (
    <SecretKeyInput field={field} error={!!fieldState.error} patchInbound={patchInbound} t={t} generate={generate} />
  )} />
}

function SecretKeyInput({ field, error, patchInbound, t, generate }: Pick<WireGuardInboundOptions, 'patchInbound' | 't'> & {
  field: ControllerRenderProps<Record<string, string>, string>; error: boolean; generate: () => void
}) {
  return (
    <FormItem className="w-full min-w-0">
      <FormLabel className="text-sm">{t('coreEditor.inbound.wireguard.secretKey', { defaultValue: 'Secret Key' })}</FormLabel>
      <FormControl className="w-full">
        <PasswordInput {...field} dir="ltr" className="h-10 w-full text-xs" autoComplete="new-password" isError={error}
          onChange={event => {
            const value = event.target.value
            field.onChange(value)
            patchInbound({ secretKey: value.trim() || undefined } as Partial<Inbound>)
          }} />
      </FormControl>
      <div className="mt-2">
        <LoaderButton type="button" onClick={generate} className="h-10 w-full text-sm font-medium transition-all hover:shadow-md sm:h-11" isLoading={false}>
          <span className="flex items-center gap-2 truncate">{t('coreEditor.inbound.wireguard.generateSecretKey', { defaultValue: 'Generate secret key' })}</span>
        </LoaderButton>
      </div>
      <FormMessage />
    </FormItem>
  )
}

function WireGuardPublicField({ secretKey, t }: { secretKey: string; t: TFunction }) {
  const publicKeyId = useId()
  const publicKey = useMemo(() => deriveWireguardPublicKey(secretKey), [secretKey])
  return (
    <div className="w-full min-w-0 space-y-2">
      <Label htmlFor={publicKeyId} className="block text-sm">
        {t('coreEditor.inbound.wireguard.publicKey', { defaultValue: 'Public Key' })}
      </Label>
      <div dir="ltr" className="flex w-full min-w-0 items-center gap-2">
        <Input
          id={publicKeyId}
          dir="ltr"
          readOnly
          value={publicKey}
          placeholder={t('coreEditor.inbound.wireguard.publicKeyUnavailable', {
            defaultValue: 'Enter a valid secret key to see the public key.',
          })}
          className="h-10 w-full min-w-0 text-xs"
        />
        {publicKey !== '' && <CopyButton value={publicKey} copiedMessage="copied" defaultMessage="clickToCopy" className="h-10 w-10 shrink-0" />}
      </div>
      <p className="text-muted-foreground text-xs leading-relaxed">
        {t('coreEditor.inbound.wireguard.publicKeyHint', {
          defaultValue: 'Derived from the secret key. The panel puts it in client configs.',
        })}
      </p>
    </div>
  )
}

function WireGuardAddressField({ value, patchInbound, t }: Pick<WireGuardInboundOptions, 'patchInbound' | 't'> & { value: unknown }) {
  const addresses = wireguardInboundAddresses(value)
  const { allocatable, invalid } = classifyWireguardAddresses(addresses)
  return (
    <div className="w-full min-w-0 space-y-1.5">
      <Label className="block text-sm">{t('coreEditor.inbound.wireguard.address', { defaultValue: 'Server Address' })}</Label>
      <StringArrayPopoverInput
        value={addresses}
        onChange={nextAddresses => {
          const cleaned = wireguardInboundAddresses(nextAddresses)
          patchInbound({ address: cleaned.length > 0 ? cleaned : undefined } as Partial<Inbound>)
        }}
        placeholder={t('coreEditor.inbound.wireguard.addressHint', {
          defaultValue: 'Example: 10.0.0.1/24',
        })}
        addPlaceholder={t('coreEditor.inbound.wireguard.addressAddPlaceholder', {
          defaultValue: 'Add address',
        })}
        addButtonLabel={t('coreEditor.inbound.wireguard.addItem', { defaultValue: 'Add' })}
        itemsLabel={t('coreEditor.inbound.wireguard.addressItems', { defaultValue: 'Addresses' })}
        emptyMessage={t('coreEditor.inbound.wireguard.noAddresses', {
          defaultValue: 'No address added.',
        })}
        className="h-10 w-full max-w-none min-w-0"
      />
      <p className="text-muted-foreground text-xs leading-relaxed">
        {t('coreEditor.inbound.wireguard.addressPoolHint', {
          defaultValue:
            'Clients get IPs from subnets with room for 4 or more addresses (IPv4 /30 or wider, IPv6 /126 or wider). Bare IPs and /31, /32, /127, /128 stay in the Xray config but give no client pool.',
        })}
      </p>
      {invalid.length > 0 ? (
        <p className="text-destructive text-xs">
          {t('coreEditor.inbound.wireguard.addressInvalid', {
            values: invalid.join(', '),
            defaultValue: 'Not an IP address or CIDR: {{values}}',
          })}
        </p>
      ) : (
        allocatable.length === 0 && (
          <p className="text-xs text-amber-600 dark:text-amber-400">
            {t('coreEditor.inbound.wireguard.addressNoPool', {
              defaultValue: 'No client subnet: the panel will not manage this inbound, so users get no WireGuard config from it.',
            })}
          </p>
        )
      )}
    </div>
  )
}

function WireGuardNumericInput({ type, field, error, patchInbound, t }: Pick<WireGuardInboundOptions, 'patchInbound' | 't'> & {
  type: 'mtu' | 'reserved'; field: ControllerRenderProps<Record<string, string>, string>; error: boolean
}) {
  const mtu = type === 'mtu'
  const change = (raw: string) => {
    field.onChange(raw)
    if (mtu) {
      const parsed = parseWireguardMtuInput(raw)
      if (parsed.ok) patchInbound({ mtu: parsed.value } as Partial<Inbound>)
    } else {
      const parsed = parseWireguardReservedInput(raw)
      if (parsed.ok) patchInbound({ reserved: parsed.value } as Partial<Inbound>)
    }
  }
  return (
    <FormItem className="w-full min-w-0">
      <FormLabel className="text-sm">{mtu
        ? t('coreEditor.inbound.wireguard.mtu', { defaultValue: 'MTU' })
        : t('coreEditor.inbound.wireguard.reserved', { defaultValue: 'Reserved' })}</FormLabel>
      <FormControl className="w-full">
        <Input {...field} dir="ltr" inputMode={mtu ? 'numeric' : undefined} className="h-10 w-full min-w-0"
          placeholder={mtu ? String(WIREGUARD_DEFAULT_MTU) : '0, 0, 0'} isError={error}
          onChange={event => change(event.target.value)} />
      </FormControl>
      <FormDescription className="text-xs leading-relaxed">{mtu
        ? t('coreEditor.inbound.wireguard.mtuHint', { defaultValue: '576 to 9000. Leave empty for 1420.' })
        : t('coreEditor.inbound.wireguard.reservedHint', { defaultValue: 'Optional. Three bytes from 0 to 255 that clients put in every packet, for example 1, 2, 3 or [1,2,3].' })}</FormDescription>
      <FormMessage />
    </FormItem>
  )
}

function WireGuardInboundLimitFields({ form, patchInbound, t }: WireGuardInboundOptions) {
  const input = (type: 'mtu' | 'reserved', field: ControllerRenderProps<Record<string, string>, string>, error: boolean) =>
    <WireGuardNumericInput type={type} field={field} error={error} patchInbound={patchInbound} t={t} />
  return <div className="grid gap-3 sm:grid-cols-2">
    <FormField control={form.control} name="wgMtu" render={({ field, fieldState }) => input('mtu', field, !!fieldState.error)} />
    <FormField control={form.control} name="wgReserved" render={({ field, fieldState }) => input('reserved', field, !!fieldState.error)} />
  </div>
}

/** WireGuard inbound interface settings. Peers stay backend managed, so there is no peer editor here. */
export function WireguardInboundFields({ inbound, form, patchInbound, t }: WireguardInboundFieldsProps) {
  const model = inbound as { secretKey?: unknown; address?: unknown }
  return (
    <div className="grid w-full min-w-0 gap-3 rounded-md border p-3 sm:col-span-2">
      <WireGuardSecretField form={form} patchInbound={patchInbound} t={t} />
      <WireGuardPublicField secretKey={typeof model.secretKey === 'string' ? model.secretKey : ''} t={t} />
      <WireGuardAddressField value={model.address} patchInbound={patchInbound} t={t} />
      <WireGuardInboundLimitFields form={form} patchInbound={patchInbound} t={t} />
    </div>
  )
}
