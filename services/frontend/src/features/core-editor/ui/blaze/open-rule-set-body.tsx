import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { ruleSetBodyId } from '../../model/blaze/named-rule-body'

export function OpenRuleSetBody({ id, name }: { id: string; name: string }) {
  const { t } = useTranslation()
  const [unavailable, setUnavailable] = useState(false)
  function open() {
    const target = document.getElementById(ruleSetBodyId(id, name))
    setUnavailable(!target)
    target?.focus()
  }
  return <><Button size="sm" variant="outline" type="button" onClick={open}>
    {t('coreEditor.blaze.openRuleSetBody')}
  </Button>{unavailable && <span role="status">{t('coreEditor.blaze.ruleSetBodyUnavailable')}</span>}</>
}
