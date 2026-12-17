import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Textarea } from '@/shared/ui/textarea'
import { Trash2 } from 'lucide-react'

interface Props {
  headerKey: string
  headerValue: string
  nameLabel: string
  valueLabel: string
  updateResponseHeaderName: (from: string, to: string) => void
  updateResponseHeaderValue: (key: string, value: string) => void
  removeResponseHeader: (key: string) => void
}

export function ResponseHeaderRow({ headerKey, headerValue, nameLabel, valueLabel, updateResponseHeaderName,
  updateResponseHeaderValue, removeResponseHeader }: Props) {
  return (
            <div className="bg-card/50 space-y-2 rounded-lg border p-3">
              <div className="flex items-start gap-2">
                <Input
                  value={headerKey}
                  onChange={e => updateResponseHeaderName(headerKey, e.target.value)}
                  placeholder={nameLabel}
                  className="font-mono text-xs"
                />
                <Button type="button" variant="ghost" size="icon" className="text-destructive hover:bg-destructive/10 h-8 w-8 shrink-0" onClick={() => removeResponseHeader(headerKey)}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
              <Textarea
                value={headerValue}
                onChange={e => updateResponseHeaderValue(headerKey, e.target.value)}
                placeholder={valueLabel}
                className="min-h-[60px] resize-none font-mono text-xs"
                rows={2}
              />
            </div>
  )
}
