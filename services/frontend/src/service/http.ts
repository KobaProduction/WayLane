// Stable adapter path required by the Orval generator.
import fetchOrval, { type BodyType as HttpBodyType, type ErrorType as HttpErrorType } from '@/shared/api/http'

export * from '@/shared/api/http'
export type BodyType<Body> = HttpBodyType<Body>
export type ErrorType<Error> = HttpErrorType<Error>

export function orvalFetcher<T>(url: string, options: RequestInit = {}): Promise<T> {
  return fetchOrval<T>(url, options)
}

export default orvalFetcher
