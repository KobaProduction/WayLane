import useDirDetection from '@/shared/lib/use-dir-detection'
import { useIsMobile } from '@/shared/lib/use-mobile'
import { Button } from '@/shared/ui/button'
import { FormLabel } from '@/shared/ui/form'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/popover'
import { Info } from 'lucide-react'

export function HostFieldHelp({ label, info }: { label: string; info: string }) {
  const dir = useDirDetection()
  const isMobile = useIsMobile()
  const side = isMobile ? 'bottom' : dir === 'rtl' ? 'left' : 'right'
  const align = isMobile ? 'center' : 'start'
  return (
    <div className="flex items-center gap-2">
      <FormLabel>{label}</FormLabel>
      <Popover>
        <PopoverTrigger asChild>
          <Button type="button" variant="ghost" size="icon" className="h-4 w-4 p-0 hover:bg-transparent">
            <Info className="text-muted-foreground h-4 w-4" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[min(90vw,20rem)] p-3 sm:w-80" side={side} align={align} sideOffset={5}>
          <p className="text-muted-foreground text-[11px]">{info}</p>
        </PopoverContent>
      </Popover>
    </div>
  )
}
