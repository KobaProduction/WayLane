import { Maximize2, Minimize2 } from 'lucide-react'
import { Button } from './button'

type ControlProps = { label: string; onClick: () => void }

export function EditorLoadingSpinner() {
  return <span className="border-primary h-8 w-8 animate-spin rounded-full border-t-2 border-b-2" />
}

export function EditorLoadingOverlay() {
  return (
    <div className="bg-background/80 absolute inset-0 z-[70] flex items-center justify-center backdrop-blur-sm">
      <EditorLoadingSpinner />
    </div>
  )
}

export function EditorExpandButton({ label, onClick }: ControlProps) {
  return (
    <Button
      type="button"
      size="icon"
      variant="ghost"
      className="bg-background/90 hover:bg-background/90 absolute top-2 right-2 z-10 backdrop-blur-sm"
      onClick={onClick}
      aria-label={label}
    >
      <Maximize2 className="h-4 w-4" />
    </Button>
  )
}

export function EditorExitButton({ label, onClick, layout }: ControlProps & { layout: 'desktop' | 'mobile' }) {
  const desktop = layout === 'desktop'
  const className = desktop ? 'h-8 w-8 shrink-0' : 'absolute top-2 right-2 z-20 h-9 w-9 rounded-full shadow-lg sm:hidden'
  return (
    <Button type="button" size="icon" variant={desktop ? 'ghost' : 'default'} className={className} onClick={onClick} aria-label={label}>
      <Minimize2 className="h-4 w-4" />
    </Button>
  )
}
