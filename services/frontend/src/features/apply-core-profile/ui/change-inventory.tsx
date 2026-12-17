import { useTranslation } from 'react-i18next'
import { previewChangeGroups, type Plan } from '../model/assignment-receipt'

export function ChangeInventory({ plan }: { plan: Plan }) {
  const { t } = useTranslation()
  const groups = previewChangeGroups(plan)
  if (!groups.length) return null
  const names = groups.reduce((count, group) => count + group.objects.length, 0)
  return <details open className="space-y-2 rounded-md bg-muted/50 p-2 text-xs">
    <summary className="cursor-pointer font-medium">{t('coreEditor.blaze.planChanges')}{names > 0 && ` (${names})`}</summary>
    {groups.map(({ section, objects }) => <div key={section} className="space-y-1">
      <p className="font-medium">{t('coreEditor.section.' + section, { defaultValue: section })}</p>
      {!!objects.length && <ul className="space-y-1">
        {objects.map(({ name, operation }, index) => <li key={index} className="flex flex-wrap gap-2">
          <span>{t('coreEditor.blaze.diff_' + operation)}</span>
          <code className="break-all" dir="ltr">/{section}/{name.replace(/~/g, '~0').replace(/\//g, '~1')}</code>
        </li>)}
      </ul>}
    </div>)}
  </details>
}
