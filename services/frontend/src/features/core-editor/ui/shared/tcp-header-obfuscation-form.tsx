import { Button } from '@/shared/ui/button'
import { FormControl, FormItem, FormLabel } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Plus, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'

interface TcpHeaderObfuscationFormProps {
  onValueChange: (value: Record<string, unknown>) => void
  currentValue: Record<string, unknown> | null
}

type HeaderSide = Record<string, unknown>
type HeaderMap = Record<string, string[]>
type HeaderChange = (next: HeaderSide) => void

function parseHeaderSides(current: TcpHeaderObfuscationFormProps['currentValue']) {
  const request = { version: '1.1', method: 'GET', path: ['/'], headers: {} }
  const response = { version: '1.1', status: '200', reason: 'OK', headers: {} }
  try {
    return {
      request: (current?.request as HeaderSide | undefined) ?? request,
      response: (current?.response as HeaderSide | undefined) ?? response,
    }
  } catch { return { request, response } }
}

const httpVersions = [
  { value: '1.0', label: 'HTTP/1.0' },
  { value: '1.1', label: 'HTTP/1.1' },
  { value: '2', label: 'HTTP/2' },
  { value: '3', label: 'HTTP/3' },
]

function HeaderVersionControl({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <FormItem>
      <FormLabel className="text-xs font-medium">{label}</FormLabel>
      <FormControl>
        <Select value={value} onValueChange={onChange}>
          <SelectTrigger className="h-9 text-xs"><SelectValue /></SelectTrigger>
          <SelectContent>{httpVersions.map(item => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
        </Select>
      </FormControl>
    </FormItem>
  )
}

function HeaderRows({ title, headers, onChange }: { title: string; headers: HeaderMap; onChange: (headers: HeaderMap) => void }) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <h4 className="text-muted-foreground text-xs font-medium tracking-wide uppercase">{title}</h4>
        <Button type="button" variant="outline" size="icon" className="h-6 w-6"
          onClick={() => onChange({ ...headers, [`header_${Object.keys(headers).length}`]: [] })}>
          <Plus className="h-3.5 w-3.5" />
        </Button>
      </div>
      {Object.entries(headers).map(([name, values]) => <HeaderRow key={name}
        name={name} values={values} headers={headers} onChange={onChange} />)}
    </div>
  )
}

function HeaderRow({ name, values, headers, onChange }: {
  name: string; values: unknown; headers: HeaderMap; onChange: (headers: HeaderMap) => void
}) {
  const { t } = useTranslation()
  const rename = (nextName: string) => {
    if (nextName === name) return
    const next = { ...headers, [nextName]: headers[name] }
    delete next[name]
    onChange(next)
  }
  const remove = () => {
    const next = { ...headers }
    delete next[name]
    onChange(next)
  }
  return (
    <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap">
      <Input placeholder={t('coreEditor.inbound.tcp.header.name', { defaultValue: 'Header name' })}
        className="h-8 min-w-[7rem] flex-1 text-xs sm:min-w-[8rem]" defaultValue={name} onBlur={event => rename(event.target.value)} />
      <Input placeholder={t('coreEditor.inbound.tcp.header.value', { defaultValue: 'Header value' })}
        className="h-8 min-w-0 flex-[2] text-xs" value={Array.isArray(values) ? values.join(', ') : String(values ?? '')}
        onChange={event => onChange({ ...headers, [name]: event.target.value.split(',').map(value => value.trim()) })} />
      <Button type="button" variant="ghost" size="icon" onClick={remove}
        className="h-8 w-8 shrink-0 self-center border-red-500/20 transition-colors hover:border-red-500 hover:bg-red-50 dark:hover:bg-red-950/20">
        <Trash2 className="h-3.5 w-3.5 text-red-500" />
      </Button>
    </div>
  )
}

const requestMethods = ['GET', 'POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS', 'PATCH', 'CONNECT']
function pathList(value: string) {
  const paths = value.split(',').map(path => path.trim()).filter(Boolean)
  return paths.length ? paths : ['/']
}

function RequestHeaderSection({ request, change }: { request: HeaderSide; change: HeaderChange }) {
  const { t } = useTranslation()
  return (
    <div className="border-border space-y-4 rounded-lg border p-4">
      <h3 className="text-sm font-semibold">{t('coreEditor.inbound.tcp.request.title', { defaultValue: 'Request' })}</h3>
      <div className="grid gap-4 sm:grid-cols-3">
        <HeaderVersionControl label={t('coreEditor.inbound.tcp.request.version', { defaultValue: 'Version' })}
          value={String(request.version ?? '1.1')} onChange={version => change({ ...request, version })} />
        <FormItem>
          <FormLabel className="text-xs font-medium">{t('coreEditor.inbound.tcp.request.method', { defaultValue: 'Method' })}</FormLabel>
          <FormControl>
            <Select value={String(request.method ?? 'GET')} onValueChange={method => change({ ...request, method })}>
              <SelectTrigger className="h-9 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>{requestMethods.map(method => <SelectItem key={method} value={method}>{method}</SelectItem>)}</SelectContent>
            </Select>
          </FormControl>
        </FormItem>
        <FormItem>
          <FormLabel className="text-xs font-medium">{t('coreEditor.inbound.tcp.request.path', { defaultValue: 'Paths (comma-separated)' })}</FormLabel>
          <FormControl>
            <Input className="h-9 text-xs" placeholder={t('coreEditor.inbound.tcp.request.pathPlaceholder', { defaultValue: '/, /api, /health' })}
              value={Array.isArray(request.path) ? request.path.join(', ') : String(request.path ?? '')}
              onChange={event => change({ ...request, path: pathList(event.target.value) })} />
          </FormControl>
        </FormItem>
      </div>
      <HeaderRows title={t('coreEditor.inbound.tcp.request.headers', { defaultValue: 'Request Headers' })}
        headers={(request.headers as HeaderMap) || {}} onChange={headers => change({ ...request, headers })} />
    </div>
  )
}

function ResponseHeaderSection({ response, change }: { response: HeaderSide; change: HeaderChange }) {
  const { t } = useTranslation()
  return (
    <div className="border-border space-y-4 rounded-lg border p-4">
      <h3 className="text-sm font-semibold">{t('coreEditor.inbound.tcp.response.title', { defaultValue: 'Response' })}</h3>
      <div className="grid gap-4 sm:grid-cols-3">
        <HeaderVersionControl label={t('coreEditor.inbound.tcp.response.version', { defaultValue: 'Version' })}
          value={String(response.version ?? '1.1')} onChange={version => change({ ...response, version })} />
        <FormItem>
          <FormLabel className="text-xs font-medium">{t('coreEditor.inbound.tcp.response.status', { defaultValue: 'Status' })}</FormLabel>
          <FormControl>
            <Input className="h-9 text-xs" placeholder={t('coreEditor.inbound.tcp.response.statusPlaceholder', { defaultValue: '200' })}
              type="number" min="100" max="599" value={String(response.status ?? '')}
              onChange={event => change({ ...response, status: event.target.value })} />
          </FormControl>
        </FormItem>
        <FormItem>
          <FormLabel className="text-xs font-medium">{t('coreEditor.inbound.tcp.response.reason', { defaultValue: 'Reason' })}</FormLabel>
          <FormControl>
            <Input className="h-9 text-xs" placeholder={t('coreEditor.inbound.tcp.response.reasonPlaceholder', { defaultValue: 'OK' })}
              value={String(response.reason ?? '')} onChange={event => change({ ...response, reason: event.target.value })} />
          </FormControl>
        </FormItem>
      </div>
      <HeaderRows title={t('coreEditor.inbound.tcp.response.headers', { defaultValue: 'Response Headers' })}
        headers={(response.headers as HeaderMap) || {}} onChange={headers => change({ ...response, headers })} />
    </div>
  )
}

export function TcpHeaderObfuscationForm({ onValueChange, currentValue }: TcpHeaderObfuscationFormProps) {
  const { request, response } = parseHeaderSides(currentValue)
  return (
    <div className="space-y-6">
      <RequestHeaderSection request={request} change={next => onValueChange({ ...currentValue, request: next })} />
      <ResponseHeaderSection response={response} change={next => onValueChange({ ...currentValue, response: next })} />
    </div>
  )
}
