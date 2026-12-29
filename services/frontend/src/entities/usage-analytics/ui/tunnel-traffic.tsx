import { ArrowDown, ArrowUp } from 'lucide-react'
import { useTranslation } from 'react-i18next'

const units = ['bytes', 'kibibytes', 'mebibytes', 'gibibytes', 'tebibytes', 'pebibytes']

export function useTrafficAmount() {
  const { t, i18n } = useTranslation()
  const format = new Intl.NumberFormat(i18n.resolvedLanguage, { maximumFractionDigits: 2 })
  return (bytes: number) => {
    const order = bytes > 0 ? Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024))) : 0
    return t('subscriptionOperator.units.' + units[order], { amount: format.format(bytes / (1024 ** order)) })
  }
}

export function TunnelTrafficAmounts({ upload, download }: { upload: string; download: string }) {
  const { t } = useTranslation()
  const amount = useTrafficAmount()
  const total = BigInt(upload) + BigInt(download)
  return <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums text-muted-foreground">
    <span className="flex items-center gap-1"><ArrowDown className="size-3.5 text-blue-500" aria-label={t('serverStats.download')} />{amount(Number(download))}</span>
    <span className="flex items-center gap-1"><ArrowUp className="size-3.5 text-teal-500" aria-label={t('serverStats.upload')} />{amount(Number(upload))}</span>
    <strong className="text-sm font-semibold text-foreground"><span className="sr-only">{t('statisticsSections.total')} </span>{amount(Number(total))}</strong>
  </span>
}
