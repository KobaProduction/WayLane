import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { CoreEditorSelect, type CoreEditorOption } from './core-editor-select'

type Choice<T extends string> = {
  value: T
  options: readonly CoreEditorOption<T>[]
  onValueChange: (value: T) => void
  message?: ReactNode
  invalid?: boolean
}

type Props<T extends string, S extends string> = {
  transport?: Choice<T>
  security?: Choice<S>
  disabled?: boolean
}

export function StreamSelectors<T extends string, S extends string>({ transport, security, disabled }: Props<T, S>) {
  const { t } = useTranslation()
  return <div className="grid gap-3 sm:col-span-2 sm:grid-cols-2">
    {transport && <div className="min-w-0">
      <CoreEditorSelect label={t('coreEditor.field.transport')} value={transport.value} options={transport.options}
        disabled={disabled || transport.options.length < 2} invalid={transport.invalid} onValueChange={transport.onValueChange} />
      {transport.message}
    </div>}
    {security && <div className="min-w-0">
      <CoreEditorSelect label={t('coreEditor.field.security')} value={security.value} options={security.options}
        disabled={disabled || security.options.length < 2} invalid={security.invalid} onValueChange={security.onValueChange} />
      {security.message}
    </div>}
  </div>
}
