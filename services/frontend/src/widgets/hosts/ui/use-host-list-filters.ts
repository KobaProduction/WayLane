import { useState, type Dispatch, type SetStateAction } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { type HostAdvanceSearchFormValues, hostAdvanceSearchFormSchema, type HostListFilters } from '@/features/filter-hosts'

function advancedFilterDefaults(filters: HostListFilters): HostAdvanceSearchFormValues {
  return {
    status: filters.status || [],
    inbound_tags: filters.inbound_tags || [],
    security: filters.security,
    is_disabled: filters.is_disabled,
  }
}

function submittedHostFilters(values: HostAdvanceSearchFormValues): Partial<HostListFilters> {
  return {
    status: values.status?.length ? values.status : undefined,
    inbound_tags: values.inbound_tags?.length ? values.inbound_tags : undefined,
    security: values.security || undefined,
    is_disabled: values.is_disabled ?? undefined,
  }
}

const blankAdvancedFilters = {
  status: undefined,
  inbound_tags: undefined,
  security: undefined,
  is_disabled: undefined,
}

function advanceSearchActions(filters: HostListFilters, setFilters: Dispatch<SetStateAction<HostListFilters>>, form: ReturnType<typeof useForm<HostAdvanceSearchFormValues>>, setOpen: (open: boolean) => void) {
  const handleAdvanceSearchOpen = (open: boolean) => {
    if (open) form.reset(advancedFilterDefaults(filters))
    setOpen(open)
  }
  const handleAdvanceSearchSubmit = (values: HostAdvanceSearchFormValues) => {
    setFilters(prev => ({ ...prev, ...submittedHostFilters(values) }))
    setOpen(false)
  }
  const handleClearAdvanceSearch = () => {
    form.reset(advancedFilterDefaults({}))
    setFilters(prev => ({ ...prev, ...blankAdvancedFilters }))
  }
  return { handleAdvanceSearchOpen, handleAdvanceSearchSubmit, handleClearAdvanceSearch }
}

export function useHostListFilters() {
  const [filters, setFilters] = useState<HostListFilters>({})
  const [isAdvanceSearchOpen, setIsAdvanceSearchOpen] = useState(false)
  const advanceSearchForm = useForm<HostAdvanceSearchFormValues>({
    resolver: zodResolver(hostAdvanceSearchFormSchema),
    defaultValues: advancedFilterDefaults(filters),
  })

  const handleFilterChange = (next: Partial<HostListFilters>) => setFilters(prev => ({ ...prev, ...next }))
  const actions = advanceSearchActions(filters, setFilters, advanceSearchForm, setIsAdvanceSearchOpen)
  return { filters, isAdvanceSearchOpen, advanceSearchForm, handleFilterChange, ...actions }
}
