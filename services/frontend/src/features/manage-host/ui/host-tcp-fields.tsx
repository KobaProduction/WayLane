import { HeaderListEditor } from './header-list-editor'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { TabsContent } from '@/shared/ui/tabs'
import { CustomVariablesPopover } from '@/entities/subscription'
import { type ControllerRenderProps, type UseFormReturn } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { type HostFormValues } from '@/entities/host'

interface HostTcpFieldsProps {
  form: UseFormReturn<HostFormValues>
}

function TcpHeaders({ form, side }: HostTcpFieldsProps & { side: 'request' | 'response' }) {
  const { t } = useTranslation()
  const name = side === 'request' ? 'transport_settings.tcp_settings.request.headers' : 'transport_settings.tcp_settings.response.headers'
  return <HeaderListEditor
    label={t(side === 'request' ? 'hostsDialog.tcp.requestHeaders' : 'hostsDialog.tcp.responseHeaders')}
    values={form.watch(name)} read={() => form.getValues(name)}
    write={next => form.setValue(name, next, { shouldDirty: true, shouldTouch: true })}
    parse={input => input.split(',').map(value => value.trim())}
    display={values => side === 'request' && !Array.isArray(values) ? '' : values.join(', ')}
    firstIndex={0} namePlaceholder={t('hostsDialog.tcp.headerName')} valuePlaceholder={t('hostsDialog.tcp.headerValue')}
    extraTools={<CustomVariablesPopover />}
  />
}

function TcpRequestMethod({ field }: { field: ControllerRenderProps<HostFormValues, 'transport_settings.tcp_settings.request.method'> }) {
  const { t } = useTranslation()
  return (
    <FormItem>
      <FormLabel>{t('hostsDialog.tcp.request.method')}</FormLabel>
      <Select onValueChange={field.onChange} value={field.value}>
        <FormControl>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
        </FormControl>
        <SelectContent>
          <SelectItem value="GET">GET</SelectItem>
          <SelectItem value="POST">POST</SelectItem>
          <SelectItem value="PUT">PUT</SelectItem>
          <SelectItem value="DELETE">DELETE</SelectItem>
          <SelectItem value="HEAD">HEAD</SelectItem>
          <SelectItem value="OPTIONS">OPTIONS</SelectItem>
          <SelectItem value="PATCH">PATCH</SelectItem>
          <SelectItem value="TRACE">TRACE</SelectItem>
          <SelectItem value="CONNECT">CONNECT</SelectItem>
        </SelectContent>
      </Select>
      <FormMessage />
    </FormItem>
  )
}

function TcpResponseReason({ field }: { field: ControllerRenderProps<HostFormValues, 'transport_settings.tcp_settings.response.reason'> }) {
  const { t } = useTranslation()
  return (
    <FormItem>
      <FormLabel>{t('hostsDialog.tcp.response.reason')}</FormLabel>
      <Select onValueChange={field.onChange} value={field.value || ''}>
        <FormControl>
          <SelectTrigger>
            <SelectValue placeholder={t('hostsDialog.selectReason')} />
          </SelectTrigger>
        </FormControl>
        <SelectContent>
          {/* 1xx Information responses */}
          <SelectGroup>
            <SelectLabel>1xx Information</SelectLabel>
            <SelectItem value="Continue">{t('hostsDialog.httpReasons.100')}</SelectItem>
            <SelectItem value="Switching Protocols">{t('hostsDialog.httpReasons.101')}</SelectItem>
          </SelectGroup>

          {/* 2xx Success responses */}
          <SelectGroup>
            <SelectLabel>2xx Success</SelectLabel>
            <SelectItem value="OK">{t('hostsDialog.httpReasons.200')}</SelectItem>
            <SelectItem value="Created">{t('hostsDialog.httpReasons.201')}</SelectItem>
            <SelectItem value="Accepted">{t('hostsDialog.httpReasons.202')}</SelectItem>
            <SelectItem value="Non-Authoritative Information">{t('hostsDialog.httpReasons.203')}</SelectItem>
            <SelectItem value="No Content">{t('hostsDialog.httpReasons.204')}</SelectItem>
            <SelectItem value="Reset Content">{t('hostsDialog.httpReasons.205')}</SelectItem>
            <SelectItem value="Partial Content">{t('hostsDialog.httpReasons.206')}</SelectItem>
          </SelectGroup>

          {/* 3xx Redirection responses */}
          <SelectGroup>
            <SelectLabel>3xx Redirection</SelectLabel>
            <SelectItem value="Multiple Choices">{t('hostsDialog.httpReasons.300')}</SelectItem>
            <SelectItem value="Moved Permanently">{t('hostsDialog.httpReasons.301')}</SelectItem>
            <SelectItem value="Found">{t('hostsDialog.httpReasons.302')}</SelectItem>
            <SelectItem value="See Other">{t('hostsDialog.httpReasons.303')}</SelectItem>
            <SelectItem value="Not Modified">{t('hostsDialog.httpReasons.304')}</SelectItem>
            <SelectItem value="Use Proxy">{t('hostsDialog.httpReasons.305')}</SelectItem>
            <SelectItem value="Temporary Redirect">{t('hostsDialog.httpReasons.307')}</SelectItem>
            <SelectItem value="Permanent Redirect">{t('hostsDialog.httpReasons.308')}</SelectItem>
          </SelectGroup>

          {/* 4xx Client Error responses */}
          <SelectGroup>
            <SelectLabel>4xx Client Error</SelectLabel>
            <SelectItem value="Bad Request">{t('hostsDialog.httpReasons.400')}</SelectItem>
            <SelectItem value="Unauthorized">{t('hostsDialog.httpReasons.401')}</SelectItem>
            <SelectItem value="Payment Required">{t('hostsDialog.httpReasons.402')}</SelectItem>
            <SelectItem value="Forbidden">{t('hostsDialog.httpReasons.403')}</SelectItem>
            <SelectItem value="Not Found">{t('hostsDialog.httpReasons.404')}</SelectItem>
            <SelectItem value="Method Not Allowed">{t('hostsDialog.httpReasons.405')}</SelectItem>
            <SelectItem value="Not Acceptable">{t('hostsDialog.httpReasons.406')}</SelectItem>
            <SelectItem value="Proxy Authentication Required">{t('hostsDialog.httpReasons.407')}</SelectItem>
            <SelectItem value="Request Timeout">{t('hostsDialog.httpReasons.408')}</SelectItem>
            <SelectItem value="Conflict">{t('hostsDialog.httpReasons.409')}</SelectItem>
            <SelectItem value="Gone">{t('hostsDialog.httpReasons.410')}</SelectItem>
            <SelectItem value="Length Required">{t('hostsDialog.httpReasons.411')}</SelectItem>
            <SelectItem value="Precondition Failed">{t('hostsDialog.httpReasons.412')}</SelectItem>
            <SelectItem value="Payload Too Large">{t('hostsDialog.httpReasons.413')}</SelectItem>
            <SelectItem value="URI Too Long">{t('hostsDialog.httpReasons.414')}</SelectItem>
            <SelectItem value="Unsupported Media Type">{t('hostsDialog.httpReasons.415')}</SelectItem>
            <SelectItem value="Range Not Satisfiable">{t('hostsDialog.httpReasons.416')}</SelectItem>
            <SelectItem value="Expectation Failed">{t('hostsDialog.httpReasons.417')}</SelectItem>
            <SelectItem value="I'm a teapot">{t('hostsDialog.httpReasons.418')}</SelectItem>
            <SelectItem value="Misdirected Request">{t('hostsDialog.httpReasons.421')}</SelectItem>
            <SelectItem value="Unprocessable Entity">{t('hostsDialog.httpReasons.422')}</SelectItem>
            <SelectItem value="Locked">{t('hostsDialog.httpReasons.423')}</SelectItem>
            <SelectItem value="Failed Dependency">{t('hostsDialog.httpReasons.424')}</SelectItem>
            <SelectItem value="Too Early">{t('hostsDialog.httpReasons.425')}</SelectItem>
            <SelectItem value="Upgrade Required">{t('hostsDialog.httpReasons.426')}</SelectItem>
            <SelectItem value="Precondition Required">{t('hostsDialog.httpReasons.428')}</SelectItem>
            <SelectItem value="Too Many Requests">{t('hostsDialog.httpReasons.429')}</SelectItem>
            <SelectItem value="Request Header Fields Too Large">{t('hostsDialog.httpReasons.431')}</SelectItem>
            <SelectItem value="Unavailable For Legal Reasons">{t('hostsDialog.httpReasons.451')}</SelectItem>
          </SelectGroup>

          {/* 5xx Server Error responses */}
          <SelectGroup>
            <SelectLabel>5xx Server Error</SelectLabel>
            <SelectItem value="Internal Server Error">{t('hostsDialog.httpReasons.500')}</SelectItem>
            <SelectItem value="Not Implemented">{t('hostsDialog.httpReasons.501')}</SelectItem>
            <SelectItem value="Bad Gateway">{t('hostsDialog.httpReasons.502')}</SelectItem>
            <SelectItem value="Service Unavailable">{t('hostsDialog.httpReasons.503')}</SelectItem>
            <SelectItem value="Gateway Timeout">{t('hostsDialog.httpReasons.504')}</SelectItem>
            <SelectItem value="HTTP Version Not Supported">{t('hostsDialog.httpReasons.505')}</SelectItem>
          </SelectGroup>
        </SelectContent>
      </Select>
      <FormMessage />
    </FormItem>
  )
}

function TcpVersionField({ form, side }: HostTcpFieldsProps & { side: 'request' | 'response' }) {
  const { t } = useTranslation()
  return (
    <FormField
      control={form.control}
      name={`transport_settings.tcp_settings.${side}.version`}
      render={({ field }) => (
        <FormItem>
          <FormLabel>{t(`hostsDialog.tcp.${side}.version`)}</FormLabel>
          <Select onValueChange={field.onChange} value={field.value}>
            <FormControl>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
            </FormControl>
            <SelectContent>
              <SelectItem value="1.0">HTTP/1.0</SelectItem>
              <SelectItem value="1.1">HTTP/1.1</SelectItem>
              <SelectItem value="2.0">HTTP/2.0</SelectItem>
              <SelectItem value="3.0">HTTP/3.0</SelectItem>
            </SelectContent>
          </Select>
          <FormMessage />
        </FormItem>
      )}
    />
  )
}

function TcpRequestPanel({ form }: HostTcpFieldsProps) {
  const { t } = useTranslation()
  return (
    <div className="space-y-4 p-2">
      <h4 className="text-sm font-medium">{t('hostsDialog.tcp.request.title')}</h4>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <TcpVersionField form={form} side="request" />

        <FormField
          control={form.control}
          name="transport_settings.tcp_settings.request.method"
          render={({ field }) => <TcpRequestMethod field={field} />}
        />
      </div>

      <TcpHeaders form={form} side="request" />
    </div>
  )
}

function TcpResponsePanel({ form }: HostTcpFieldsProps) {
  const { t } = useTranslation()
  return (
    <div className="space-y-4 p-2">
      <h4 className="text-sm font-medium">{t('hostsDialog.tcp.response.title')}</h4>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <TcpVersionField form={form} side="response" />

        <FormField
          control={form.control}
          name="transport_settings.tcp_settings.response.status"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('hostsDialog.tcp.response.status')}</FormLabel>
              <FormControl>
                <Input {...field} placeholder="200" pattern="[1-5]\d{2}" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="transport_settings.tcp_settings.response.reason"
          render={({ field }) => <TcpResponseReason field={field} />}
        />
      </div>

      <TcpHeaders form={form} side="response" />
    </div>
  )
}

export function HostTcpFields({ form }: HostTcpFieldsProps) {
  const { t } = useTranslation()
  const dir = useDirDetection()

  return (
    <TabsContent dir={dir} value="tcp" className="space-y-4 p-2">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <FormField
          control={form.control}
          name="transport_settings.tcp_settings.header"
          render={({ field }) => (
            <FormItem className="col-span-2">
              <FormLabel>{t('hostsDialog.tcp.header')}</FormLabel>
              <Select onValueChange={value => field.onChange(value === '__default' ? '' : value)} value={field.value || '__default'}>
                <FormControl>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  <SelectItem value="__default">{t('hostsDialog.tcp.defaultHeader', { defaultValue: 'Inbound default' })}</SelectItem>
                  <SelectItem value="none">None</SelectItem>
                  <SelectItem value="http">HTTP</SelectItem>
                </SelectContent>
              </Select>
              <FormMessage />
            </FormItem>
          )}
        />
      </div>

      {form.watch('transport_settings.tcp_settings.header') === 'http' && (
        <>
          <TcpRequestPanel form={form} />

          <TcpResponsePanel form={form} />
        </>
      )}
    </TabsContent>
  )
}
