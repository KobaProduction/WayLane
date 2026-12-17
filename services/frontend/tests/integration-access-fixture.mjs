// Iso-only data for real Unified Subscription Access routes. No usable link/key.
export const accessPath = '/subscriptions/access'
export const accessApi = '/api/subscription-access'
export const accessTabs = ['', 'clients', 'response-policies', 'hwid', 'browser', 'webhooks', 'simulator', 'notifications']
export const accessSnapshot = {
  etag: 'fixture-initial-revision',
  hwid: { enabled: false, forced: false, require_hwid_for_manual_sub: false, fallback_limit: 0, min_limit: 0, max_limit: 0 },
  config: {
    client_editor_version: 2, update_interval: 48, profile_title: 'Fixture default profile',
    allow_browser_config: true, rules: [], applications: [], custom_variables: [],
    response_headers: {}, header_placement: 'header',
    response_policy: { enabled: true, rules: [], notices: {}, presets: {}, external_denial_codes: [], default_language: 'en' },
    commercial_access_webhook: { enabled: false, webhook_url: null, timeout_seconds: 4, allow_private_network: false },
    device_events: { webhook_enabled: false, webhook_url: null, allow_private_network: false },
  },
}
export const accessReads = {
  [accessApi]: accessSnapshot,
  [accessApi + '/presets']: { payment_required: { en: { title: 'Fixture payment needed', text: 'Open your account', lines: ['Synthetic copy'] } } },
  [accessApi + '/device-events']: { items: [], total: 0 },
  [accessApi + '/device-events/summary']: {},
}
export const obsoleteAccess = path => [
  '/api/subscription-firewall', '/api/subscription-response-policies', '/api/settings/subscriptions', '/api/settings/hwid',
].some(prefix => path === prefix || path.startsWith(prefix + '/'))
