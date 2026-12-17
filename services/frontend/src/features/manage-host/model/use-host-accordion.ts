import { useEffect, useState } from 'react'

type HostMode = 'xray' | 'wireguard'

function useAccordionSections(isDialogOpen: boolean, resolvedHostMode: HostMode) {
  const [openSection, setOpenSection] = useState<string | undefined>(undefined)
  const [wireguardOpenSection, setWireguardOpenSection] = useState<string | undefined>(undefined)
  useEffect(() => {
    if (!isDialogOpen) {
      return
    }

    if (resolvedHostMode === 'wireguard') {
      setOpenSection(undefined)
    } else {
      setWireguardOpenSection(undefined)
    }
  }, [resolvedHostMode, isDialogOpen])
  return { openSection, setOpenSection, wireguardOpenSection, setWireguardOpenSection }
}

function useHostAccordionHandlers(sections: ReturnType<typeof useAccordionSections>) {
  const { setOpenSection, setWireguardOpenSection } = sections
  const [isTransportOpen, setIsTransportOpen] = useState(false)
  const handleWireguardAccordionChange = (value: string) => {
    setWireguardOpenSection(value || undefined)
  }
  const handleAccordionChange = (value: string) => {
    if (value === 'transport') {
      setIsTransportOpen(true)
    }
    setOpenSection(prevSection => (prevSection === value ? undefined : value))
  }
  return { isTransportOpen, setIsTransportOpen, handleAccordionChange, handleWireguardAccordionChange }
}

export function useHostAccordion(isDialogOpen: boolean, resolvedHostMode: HostMode) {
  const sections = useAccordionSections(isDialogOpen, resolvedHostMode)
  const handlers = useHostAccordionHandlers(sections)
  function resetAccordion() {
    sections.setOpenSection(undefined)
    sections.setWireguardOpenSection(undefined)
    handlers.setIsTransportOpen(false)
  }
  return { ...sections, ...handlers, resetAccordion }
}
