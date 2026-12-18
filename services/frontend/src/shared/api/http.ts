import { getAuthToken } from '@/shared/lib/authStorage'
import { dateUtils } from '@/shared/lib/dateFormatter'
import { $fetch as ofetch, type FetchError, type FetchOptions } from 'ofetch'

const requestDefaults: FetchOptions = {
  baseURL: import.meta.env.VITE_BASE_API,
  onRequest({ options }) {
    const token = getAuthToken()
    options.headers.set('X-Client-Timezone', dateUtils.getSystemTimeZone())
    options.headers.set('X-Client-Timezone-Offset-Minutes', String(-new Date().getTimezoneOffset()))
    if (token) options.headers.set('Authorization', 'Bearer ' + token)
  },
}

let onUnauthorized: (() => void) | undefined

export function setApiUnauthorizedHandler(handler: () => void): void {
  onUnauthorized = handler
}

export function rejectsCurrentApiSession(status: number, authorization: string | null, currentToken: string | null): boolean {
  return status === 401 && Boolean(currentToken) && authorization === 'Bearer ' + currentToken
}

export const $fetch = ofetch.create({
  ...requestDefaults,
  onResponseError({ options, response }) {
    if (rejectsCurrentApiSession(response.status, options.headers.get('Authorization'), getAuthToken())) {
      onUnauthorized?.()
    }
  },
})

// Background diagnostics still carry the session header, but can't expire the panel session.
export const backgroundFetch = ofetch.create(requestDefaults)
export const fetcher = $fetch
export const fetch = fetcher

export type ErrorType<Error> = FetchError<{ detail: Error }>
export type BodyType<BodyData> = BodyData

/**
 * Mutator called by orval v8+ generated code.
 * Orval v8 uses the signature: (url: string, options: RequestInit)
 * Query params are pre-encoded into the URL by the generated getXxxUrl() helpers.
 */
export const orvalFetcher = async <T>(url: string, options: RequestInit = {}): Promise<T> => {
  const { method = 'GET', body, headers, signal } = options

  return fetcher<T>(url, {
    method: method as FetchOptions<'json'>['method'],
    body: body ?? undefined,
    headers: headers as HeadersInit | undefined,
    signal,
  })
}

export default orvalFetcher
