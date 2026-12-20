import { AlertTriangle } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { XrayCompatibility } from '../model/engine-compatibility'

export function XrayWarnings({ report }: { report?: XrayCompatibility | null }) {
  const { t } = useTranslation()
  if (!report?.xray_warnings?.length) return null
  return <div role="status" className="flex items-start gap-2 text-sm text-amber-700 dark:text-amber-400">
    <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
    <div className="min-w-0 space-y-0.5">
      <p className="font-medium">{t(report.xray_compatible ? 'vpnLibrary.partial' : 'vpnLibrary.unavailable')}</p>
      <ul className="text-xs leading-relaxed text-muted-foreground">
        {report.xray_warnings.map(({ code, name }, index) => <li className="break-words" key={code + name + index}>
          {name && <><bdi className="font-medium text-foreground">{name}</bdi> · </>}
          {t(`vpnLibrary.warnings.${code}`)}
        </li>)}
      </ul>
    </div>
  </div>
}
