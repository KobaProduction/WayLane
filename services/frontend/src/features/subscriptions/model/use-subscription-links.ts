import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { SUBSCRIPTION_QUERY_KEY } from '@/entities/subscription'
import { getLinks, updateLinks } from '../api/subscription-links'
import type { LinkAction, LinkChange, Links } from './link-draft'

const linksKey = (uuid: string) => [...SUBSCRIPTION_QUERY_KEY, 'links', uuid]

export function useSubscriptionLinks(uuid: string) {
  return useQuery({
    queryKey: linksKey(uuid),
    queryFn: ({ signal }) => getLinks(uuid, signal),
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  })
}

function linkError(status?: number) {
  if (status === 409) return 'subscriptionLinks.conflict'
  if (status === 503) return 'subscriptionLinks.unavailable'
  return 'subscriptionRequestFailed'
}

export function useMigration(uuid: string, initial: Links) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const [dialog, open] = useState<Exclude<LinkAction, 'bind'> | null>(null)
  const save = useMutation({
    mutationKey: [...SUBSCRIPTION_QUERY_KEY, 'edit', uuid, 'links'],
    mutationFn: (change: LinkChange) => updateLinks(uuid, initial, change),
    onSuccess: links => {
      client.setQueryData(linksKey(uuid), links)
      toast.success(t('subscriptionLinks.saved'))
    },
    onSettled: () => open(null),
    onError: (error: Error & { status?: number }) => {
      if (error.status === 409) void client.invalidateQueries({ queryKey: linksKey(uuid) })
      if (error.status !== 422) toast.error(t(linkError(error.status)))
    },
  })
  return { dialog, open, save }
}
