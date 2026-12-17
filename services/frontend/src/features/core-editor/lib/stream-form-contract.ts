export type StreamFormT = (key: string, options?: Record<string, unknown>) => string

/** Callback for controls such as passwords whose raw text is always accepted. */
export const ignoreValidity = (): void => {}
