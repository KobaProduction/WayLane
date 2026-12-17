import { getAdminAccessErrorMessage } from '@/entities/administrator'
import { getCurrentAdmin, passkeyLoginOptions, passkeyLoginVerify, useAdminToken } from '@/shared/api/generated'
import { getAuthToken, removeAuthToken, setAuthToken } from '@/shared/lib/authStorage'
import { fromBase64Url, serializeCredential } from '@/shared/lib/passkeys'
import { queryClient } from '@/shared/lib/query-client'
import { zodResolver } from '@hookform/resolvers/zod'
import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate, type NavigateFunction } from 'react-router'
import { toast } from 'sonner'
import { z } from 'zod'

const schema = z.object({
  username: z.string().min(1, 'login.fieldRequired'),
  password: z.string().min(1, 'login.fieldRequired'),
})

type LoginSchema = z.infer<typeof schema>
type TokenResponse = { access_token?: string; data?: { access_token?: string } }

function useLoginRoute(navigate: NavigateFunction) {
  const { pathname } = useLocation()
  useEffect(() => {
    if (pathname !== '/login') navigate('/login', { replace: true })
  }, [pathname, navigate])

  useEffect(() => {
    const token = getAuthToken()
    if (!token) return
    const controller = new AbortController()
    void getCurrentAdmin({ signal: controller.signal }).then(() => navigate('/', { replace: true }))
      .catch(error => discardRejectedSession(error, token))
    return () => controller.abort()
  }, [navigate])
}

function discardRejectedSession(error: { name?: string; status?: number } | null, token: string) {
  if (error?.name === 'AbortError' || getAuthToken() !== token) return
  // Only a confirmed auth failure invalidates the unchanged session.
  if (error?.status !== 401 && error?.status !== 403) return
  void queryClient.cancelQueries()
  removeAuthToken()
  queryClient.clear()
}

function usePasswordSignIn(navigate: NavigateFunction) {
  const { mutate: login, isPending: loading, error } = useAdminToken({
    mutation: {
      onSuccess(response) {
        const body = response as unknown as TokenResponse
        const accessToken = body.access_token ?? body.data?.access_token
        if (!accessToken) return
        setAuthToken(accessToken)
        navigate('/', { replace: true })
      },
    },
  })
  const handleLogin = (values: LoginSchema) => login({ data: { ...values, grant_type: 'password' } })
  return { handleLogin, error, loading }
}

async function verifyPasskeyLogin(username: string) {
  const identity = username ? { username } : {}
  const options: any = await passkeyLoginOptions(identity)
  options.challenge = fromBase64Url(options.challenge)
  options.allowCredentials = options.allowCredentials?.map((item: any) => ({ ...item, id: fromBase64Url(item.id) }))
  const credential = await navigator.credentials.get({ publicKey: options })
  if (!credential) throw new Error('No passkey was provided')
  return passkeyLoginVerify({ ...identity, credential: serializeCredential(credential) })
}

function passkeySignInHandler(
  navigate: NavigateFunction, readUsername: () => string,
  setPasskeyLoading: (loading: boolean) => void, t: ReturnType<typeof useTranslation>['t'],
) {
  return async () => {
    const username = readUsername().trim()
    if (!window.PublicKeyCredential) {
      toast.error(t('login.passkeyUnsupported', { defaultValue: 'Passkeys are not supported in this browser.' }))
      return
    }
    setPasskeyLoading(true)
    try {
      const data = await verifyPasskeyLogin(username)
      setAuthToken(data.access_token)
      navigate('/', { replace: true })
    } catch (error) {
      toast.error(t('login.passkeyFailed', { defaultValue: 'Passkey login failed' }), { description: getAdminAccessErrorMessage(error) })
    } finally { setPasskeyLoading(false) }
  }
}

function usePasskeySignIn(navigate: NavigateFunction, readUsername: () => string) {
  const { t } = useTranslation()
  const [passkeyLoading, setPasskeyLoading] = useState(false)
  return { handlePasskeyLogin: passkeySignInHandler(navigate, readUsername, setPasskeyLoading, t), passkeyLoading }
}

export function useSignIn() {
  const navigate = useNavigate()
  const { register, getValues, formState: { errors }, handleSubmit } = useForm<LoginSchema>({
    defaultValues: { username: '', password: '' },
    resolver: zodResolver(schema),
  })
  useLoginRoute(navigate)
  const password = usePasswordSignIn(navigate)
  const passkey = usePasskeySignIn(navigate, () => getValues('username'))
  return { register, errors, handleSubmit, ...password, ...passkey }
}
