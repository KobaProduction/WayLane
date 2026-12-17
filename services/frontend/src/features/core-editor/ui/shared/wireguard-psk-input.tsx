import { forwardRef } from 'react'
import type { ComponentPropsWithoutRef } from 'react'
import { RefreshCcw } from 'lucide-react'
import { Button } from '@/shared/ui/button'
import { PasswordInput } from '@/shared/ui/password-input'
import { generateWireGuardPresharedKey } from '@/entities/core-config'
import { cn } from '@/shared/lib/utils'

/** One secret input and cryptographic PSK generator shared by all engine
 * adapters. The input owns no persistence, secret cache or preset expansion. */
export const WireGuardPresharedKeyInput = forwardRef<HTMLInputElement, {
  value: string
  onChange: (value: string) => void
  generateLabel: string
  onGenerated?: (value: string) => void
} & Omit<ComponentPropsWithoutRef<typeof PasswordInput>, 'value' | 'onChange' | 'type'>>(
  ({ value, onChange, generateLabel, onGenerated, className, ...inputProps }, ref) => (
    <div dir="ltr" className={cn('flex min-w-0 items-center gap-2', className)}>
      <PasswordInput {...inputProps} ref={ref} dir="ltr" autoComplete="new-password"
        className="min-w-0 flex-1 text-xs" value={value}
        onChange={event => onChange(event.target.value)} />
      <Button type="button" size="icon" variant="outline" className="size-9 shrink-0"
        disabled={inputProps.disabled} aria-label={generateLabel} title={generateLabel}
        onClick={() => {
          const generated = generateWireGuardPresharedKey()
          onChange(generated)
          onGenerated?.(generated)
        }}>
        <RefreshCcw className="size-3.5" aria-hidden />
      </Button>
    </div>
  ),
)
WireGuardPresharedKeyInput.displayName = 'WireGuardPresharedKeyInput'
