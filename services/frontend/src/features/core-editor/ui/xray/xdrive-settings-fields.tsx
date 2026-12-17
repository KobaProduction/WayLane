import {
  FieldMessages,
  OtherFieldMessages,
  ParsedTextField,
  SelectField,
  StreamFormHint,
  StringListField,
  TrimmedTextField,
  type StreamFormT,
} from './stream-form-inputs'
import { useInvalidFieldsReporter } from './stream-form-validity'
import { cleanStringList, formatJsonObjectInput, formatNumberInput, isPlainObject, parseJsonObjectInput, setRecordKey } from '../../lib/stream-form-fields'
import type { StreamFieldIssue } from '../../lib/stream-form-fields'
import {
  applyXdriveService,
  isXdriveGoogleDriveService,
  parseXdriveNumberInput,
  setXdriveGoogleDriveSecret,
  XDRIVE_TUNING_FIELDS,
  xdriveGoogleDriveSecrets,
  xdriveServiceSelectOptions,
  type XdriveTuningField,
} from '../../lib/xdrive-fields'
import { XDRIVE_DEFAULTS, XDRIVE_LIMITS, type XDriveService } from '@waylane/xray-config-kit'

export interface XdriveSettingsFieldsProps {
  /** the xdrive transport model (inbound, keeps `type`) or `streamSettings.xdriveSettings` (outbound) */
  value: Record<string, unknown>
  onChange: (next: Record<string, unknown>) => void
  issues: readonly StreamFieldIssue[]
  onInvalidInputsChange: (fields: readonly string[]) => void
  t: StreamFormT
  /** Issue fields the surrounding form shows under its own inputs (for example `transport` and `security` under the outbound stream selects); the box does not repeat them. */
  shownElsewhere?: readonly string[]
}

function tuningLabel(field: XdriveTuningField, t: StreamFormT): string {
  switch (field) {
    case 'segmentBytes':
      return t('coreEditor.xdrive.segmentBytes', { defaultValue: 'Segment size (bytes)' })
    case 'flushIntervalMs':
      return t('coreEditor.xdrive.flushIntervalMs', { defaultValue: 'Flush interval (ms)' })
    case 'pollIntervalMs':
      return t('coreEditor.xdrive.pollIntervalMs', { defaultValue: 'Poll interval (ms)' })
    case 'maxPollIntervalMs':
      return t('coreEditor.xdrive.maxPollIntervalMs', { defaultValue: 'Max poll interval (ms)' })
    case 'sessionTtlSeconds':
      return t('coreEditor.xdrive.sessionTtlSeconds', { defaultValue: 'Session TTL (seconds)' })
    case 'concurrency':
      return t('coreEditor.xdrive.concurrency', { defaultValue: 'Concurrency' })
    case 'eagerWindowMs':
      return t('coreEditor.xdrive.eagerWindowMs', { defaultValue: 'Eager window (ms)' })
    case 'holeTimeoutMs':
      return t('coreEditor.xdrive.holeTimeoutMs', { defaultValue: 'Hole timeout (ms)' })
  }
}

function tuningHint(field: XdriveTuningField, t: StreamFormT): string | undefined {
  if (field === 'segmentBytes') return t('coreEditor.xdrive.capHint', { max: XDRIVE_LIMITS.segmentBytes, defaultValue: 'Xray caps this at {{max}}.' })
  if (field === 'concurrency') return t('coreEditor.xdrive.capHint', { max: XDRIVE_LIMITS.concurrency, defaultValue: 'Xray caps this at {{max}}.' })
  return undefined
}

type XdriveTemplateProps = Pick<XdriveSettingsFieldsProps, 'value' | 'issues' | 't'> & {
  setKey: (key: string, next: unknown) => void
  report: (field: string, invalid: boolean) => void
}

function XdriveTemplateFields({ t, value, setKey, issues, report }: XdriveTemplateProps) {
  return (
        <>
          <StringListField
            label={t('coreEditor.xdrive.secrets', { defaultValue: 'Secrets' })}
            hint={t('coreEditor.xdrive.secretsHint', { defaultValue: 'The template reads them as {secret0}, {secret1} and so on.' })}
            placeholder={t('coreEditor.stringArrayPopover.noValuesPlaceholder', { defaultValue: 'No values' })}
            value={cleanStringList(value.secrets)}
            onChange={list => setKey('secrets', list.length > 0 ? list : undefined)}
            t={t}
          >
            <FieldMessages issues={issues} field="secrets" />
          </StringListField>
          <ParsedTextField
            label={t('coreEditor.xdrive.template', { defaultValue: 'Template (JSON object)' })}
            hint={t('coreEditor.xdrive.templateHint', { defaultValue: 'Describes the storage API requests.' })}
            multiline
            stored={isPlainObject(value.template) ? value.template : undefined}
            parse={parseJsonObjectInput}
            format={formatJsonObjectInput}
            invalidMessage={t('coreEditor.xdrive.templateInvalid', { defaultValue: 'The template must be a JSON object.' })}
            onValue={next => setKey('template', next)}
            onValidityChange={invalid => report('template', invalid)}
          >
            <FieldMessages issues={issues} field="template" />
          </ParsedTextField>
        </>
  )
}

function serviceLabel(option: string, t: StreamFormT) {
    if (option === 'local') return t('coreEditor.xdrive.serviceLocal', { defaultValue: 'Local folder (local)' })
    if (option === 'template') return t('coreEditor.xdrive.serviceTemplate', { defaultValue: 'Custom template (template)' })
    // Xray's own service name, in either spelling.
    if (isXdriveGoogleDriveService(option)) return 'Google Drive'
    return option
}

function folderCopy(service: string, t: StreamFormT) {
  if (service === 'local') return {
    label: t('coreEditor.xdrive.folderLocal', { defaultValue: 'Folder path' }),
    hint: t('coreEditor.xdrive.folderLocalHint', { defaultValue: 'A directory both sides can reach, mostly for testing.' }),
  }
  if (isXdriveGoogleDriveService(service)) return {
    label: t('coreEditor.xdrive.folderGoogleDrive', { defaultValue: 'Folder ID' }),
    hint: t('coreEditor.xdrive.folderGoogleDriveHint', { defaultValue: 'The ID of the Drive folder both sides share.' }),
  }
  return {
    label: t('coreEditor.xdrive.folderTemplate', { defaultValue: 'Folder' }),
    hint: service === 'template' ? t('coreEditor.xdrive.folderTemplateHint', { defaultValue: 'Optional. The template reads it as {folder}.' }) : undefined,
  }
}

/** XDrive transport settings shared by inbound and outbound, on VLESS only. */
export function XdriveSettingsFields({ value, onChange, issues, onInvalidInputsChange, t, shownElsewhere = [] }: XdriveSettingsFieldsProps) {
  const report = useInvalidFieldsReporter(onInvalidInputsChange)
  const service = typeof value.service === 'string' ? value.service : ''
  const isGoogleDrive = isXdriveGoogleDriveService(service)
  const isTemplate = service === 'template'
  const secrets = xdriveGoogleDriveSecrets(value)
  const shownFields = ['service', 'remoteFolder', ...(isGoogleDrive || isTemplate ? ['secrets'] : []), ...(isTemplate ? ['template'] : []), ...XDRIVE_TUNING_FIELDS, ...shownElsewhere]
  const { label: folderLabel, hint: folderHint } = folderCopy(service, t)
  const setKey = (key: string, next: unknown) => onChange(setRecordKey(value, key, next))
  const setSecret = (index: 0 | 1 | 2, text: string | undefined) => onChange(setXdriveGoogleDriveSecret(value, index, text))

  return (
    <div className="grid w-full min-w-0 gap-3 rounded-md border p-3 sm:col-span-2">
      <div className="grid gap-1">
        <p className="text-sm font-medium">{t('coreEditor.xdrive.title', { defaultValue: 'XDrive' })}</p>
        <StreamFormHint>{t('coreEditor.xdrive.tlsHint', { defaultValue: 'With XDrive, TLS settings only shape the HTTPS client that talks to the storage API.' })}</StreamFormHint>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField
          label={t('coreEditor.xdrive.service', { defaultValue: 'Storage service' })}
          value={service}
          options={xdriveServiceSelectOptions(value.service).map(option => ({ value: option, label: serviceLabel(option, t) }))}
          onValueChange={next => {
            // The options other than the stored one all come from the kit's service list.
            if (next !== service) onChange(applyXdriveService(value, next as XDriveService))
          }}
        >
          <FieldMessages issues={issues} field="service" />
        </SelectField>
        <TrimmedTextField label={folderLabel} hint={folderHint} stored={value.remoteFolder} onValue={next => setKey('remoteFolder', next)}>
          <FieldMessages issues={issues} field="remoteFolder" />
        </TrimmedTextField>
      </div>

      {isGoogleDrive && (
        <div className="grid w-full min-w-0 gap-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <TrimmedTextField label={t('coreEditor.xdrive.clientId', { defaultValue: 'Client ID' })} stored={secrets[0]} onValue={next => setSecret(0, next)} />
            <TrimmedTextField label={t('coreEditor.xdrive.clientSecret', { defaultValue: 'Client secret' })} password stored={secrets[1]} onValue={next => setSecret(1, next)} />
            <TrimmedTextField label={t('coreEditor.xdrive.refreshToken', { defaultValue: 'Refresh token' })} password stored={secrets[2]} onValue={next => setSecret(2, next)} />
          </div>
          <StreamFormHint>{t('coreEditor.xdrive.googleDriveHint', { defaultValue: 'OAuth credentials of the Google account that owns the folder.' })}</StreamFormHint>
          <FieldMessages issues={issues} field="secrets" />
        </div>
      )}

      {isTemplate && <XdriveTemplateFields t={t} value={value} setKey={setKey} issues={issues} report={report} />}

      <div className="grid gap-1">
        <p className="text-sm font-medium">{t('coreEditor.xdrive.tuning', { defaultValue: 'Tuning' })}</p>
        <StreamFormHint>{t('coreEditor.xdrive.tuningHint', { defaultValue: 'Empty or 0 uses the Xray default shown in each field.' })}</StreamFormHint>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {XDRIVE_TUNING_FIELDS.map(field => (
          <ParsedTextField
            key={field}
            label={tuningLabel(field, t)}
            hint={tuningHint(field, t)}
            placeholder={String(XDRIVE_DEFAULTS[field])}
            stored={typeof value[field] === 'number' ? (value[field] as number) : undefined}
            parse={parseXdriveNumberInput}
            format={formatNumberInput}
            invalidMessage={t('coreEditor.xdrive.numberInvalid', { defaultValue: 'Enter a whole number from 0 to 4294967295.' })}
            onValue={next => setKey(field, next)}
            onValidityChange={invalid => report(field, invalid)}
          >
            <FieldMessages issues={issues} field={field} />
          </ParsedTextField>
        ))}
      </div>

      <OtherFieldMessages issues={issues} shownFields={shownFields} />
    </div>
  )
}
