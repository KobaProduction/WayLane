const formatApiDetail = (detail: unknown): string | undefined => {
  if (!detail) return undefined
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail)) {
    return detail
      .map(item => formatApiDetail(item))
      .filter(Boolean)
      .join('\n')
  }
  if (typeof detail === 'object') {
    return Object.entries(detail as Record<string, unknown>)
      .map(([key, value]) => {
        const message = formatApiDetail(value)
        return message ? `${key}: ${message}` : key
      })
      .join('\n')
  }
  return String(detail)
}

export const getAdminAccessErrorMessage = (error: unknown) => {
  const err = error as {
    data?: { detail?: unknown }
    response?: { _data?: { detail?: unknown }; data?: { detail?: unknown } }
    message?: string
  } | null | undefined
  return formatApiDetail(err?.data?.detail ?? err?.response?._data?.detail ?? err?.response?.data?.detail) || err?.message || 'Request failed'
}
