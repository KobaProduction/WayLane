import { Button } from '@/shared/ui/button'
import { FormControl, FormField, FormItem, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Copy, Trash2 } from 'lucide-react'
import { memo, useCallback } from 'react'
import { UseFormReturn } from 'react-hook-form'
import { type HostFormValues } from '@/entities/host'

// Memoized Noise Item Component for optimal performance
interface NoiseItemProps {
  index: number
  form: UseFormReturn<HostFormValues>
  onRemove: (index: number) => void
  onDuplicate: (index: number) => void
  t: (key: string) => string
}

function NoiseContentFields({ index, form, t }: Pick<NoiseItemProps, 'index' | 'form' | 't'>) {
  return (
    <div className="grid grid-cols-2 gap-2 pl-7">
      <FormField
        control={form.control}
        name={`noise_settings.xray.${index}.packet`}
        render={({ field }) => (
          <FormItem>
            <FormControl>
              <Input
                placeholder={t('hostsDialog.noise.packetPlaceholder')}
                {...field}
                // Xray noise packets are strings; show a list packet stored through the API as JSON.
                value={Array.isArray(field.value) ? JSON.stringify(field.value) : (field.value ?? '')}
                className="h-8"
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name={`noise_settings.xray.${index}.delay`}
        render={({ field }) => (
          <FormItem>
            <FormControl>
              <Input placeholder={t('hostsDialog.noise.delayPlaceholder')} {...field} value={field.value ?? ''} className="h-8" />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
    </div>
  )
}

export const NoiseItem = memo<NoiseItemProps>(({ index, form, onRemove, onDuplicate, t }) => {
  const handleRemove = useCallback(() => {
    onRemove(index)
  }, [index, onRemove])

  const handleDuplicate = useCallback(() => {
    onDuplicate(index)
  }, [index, onDuplicate])

  return (
    <div className="space-y-2 rounded-md border p-2">
      {/* Row 1: type, apply_to, actions */}
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground w-5 shrink-0 text-center text-xs">{index + 1}</span>
        <FormField
          control={form.control}
          name={`noise_settings.xray.${index}.type`}
          render={({ field }) => (
            <FormItem className="w-[110px] shrink-0">
              <Select onValueChange={field.onChange} value={field.value}>
                <FormControl>
                  <SelectTrigger className="h-8">
                    <SelectValue placeholder={t('hostsDialog.noise.type')} />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  <SelectItem value="rand">rand</SelectItem>
                  <SelectItem value="str">str</SelectItem>
                  <SelectItem value="base64">base64</SelectItem>
                  <SelectItem value="hex">hex</SelectItem>
                </SelectContent>
              </Select>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name={`noise_settings.xray.${index}.apply_to`}
          render={({ field }) => (
            <FormItem className="w-[100px] shrink-0">
              <Select onValueChange={field.onChange} value={field.value}>
                <FormControl>
                  <SelectTrigger className="h-8">
                    <SelectValue placeholder={t('hostsDialog.noise.applyTo')} />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  <SelectItem value="ip">ip</SelectItem>
                  <SelectItem value="ipv4">ipv4</SelectItem>
                  <SelectItem value="ipv6">ipv6</SelectItem>
                </SelectContent>
              </Select>
              <FormMessage />
            </FormItem>
          )}
        />
        <div className="ml-auto flex items-center gap-1">
          <Button type="button" variant="ghost" size="icon" className="hover:bg-muted/70 h-8 w-8 shrink-0 transition-colors" onClick={handleDuplicate} title={t('hostsDialog.noise.duplicateNoise')}>
            <Copy className="h-4 w-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 shrink-0 border-red-500/20 transition-colors hover:border-red-500 hover:bg-red-50 dark:hover:bg-red-950/20"
            onClick={handleRemove}
            title={t('hostsDialog.noise.removeNoise')}
          >
            <Trash2 className="h-4 w-4 text-red-500" />
          </Button>
        </div>
      </div>
      {/* Row 2: packet, delay */}
        <NoiseContentFields index={index} form={form} t={t} />
    </div>
  )
})


NoiseItem.displayName = 'NoiseItem'
