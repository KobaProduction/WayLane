import { useState, useRef, useEffect, useCallback, type Dispatch, type SetStateAction } from 'react'
import { debounce } from 'es-toolkit'

function useSearchDebouncer(setDebouncedSearch: Dispatch<SetStateAction<string | undefined>>, delay: number) {
  const debouncer = useRef(
    debounce((value: string) => {
      setDebouncedSearch(value || undefined)
    }, delay),
  )

  useEffect(() => {
    return () => {
      debouncer.current.cancel()
    }
  }, [])

  return debouncer
}

function useResetOnInitialValue(
  initial: string,
  debouncer: ReturnType<typeof useSearchDebouncer>,
  setSearch: Dispatch<SetStateAction<string>>,
  setDebouncedSearch: Dispatch<SetStateAction<string | undefined>>,
) {
  useEffect(() => {
    debouncer.current.cancel()
    setSearch(prev => (prev === initial ? prev : initial))
    setDebouncedSearch(prev => (prev === (initial || undefined) ? prev : initial || undefined))
  }, [initial])
}

export function useDebouncedSearch(initialValue: string = '', delay: number = 300) {
  const normalizedInitialValue = initialValue || ''
  const [search, setSearch] = useState(normalizedInitialValue)
  const [debouncedSearch, setDebouncedSearch] = useState<string | undefined>(normalizedInitialValue || undefined)
  const debouncedSearchRef = useSearchDebouncer(setDebouncedSearch, delay)

  useResetOnInitialValue(normalizedInitialValue, debouncedSearchRef, setSearch, setDebouncedSearch)

  const handleSearchChange = useCallback((value: string) => {
    setSearch(value)
    debouncedSearchRef.current(value)
  }, [])

  return { search, debouncedSearch, setSearch: handleSearchChange }
}
