import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'

import { EditableTitleButton } from './editable-title-button'
import { PaginationLink, PaginationNext } from './pagination'
import { PasswordInput } from './password-input'
import { SearchViewToolbar } from './search-view-toolbar'
import { Select, SelectTrigger, SelectValue } from './select'
import { TutorialLink } from './tutorial-link'

const i18n = createInstance()
await i18n.init({
  lng: 'en',
  resources: { en: { translation: {
    search: 'Find configurations', next: 'Next', tutorial: 'View tutorial', listControls: { clearSearch: 'Clear search' },
  } } },
  react: { useSuspense: false },
})

function renderControl(element: ReactNode) {
  return renderToStaticMarkup(<I18nextProvider i18n={i18n}>{element}</I18nextProvider>)
}

test('shared pagination and title controls never submit surrounding forms', () => {
  const pagination = renderControl(<PaginationLink isActive>2</PaginationLink>)
  assert.match(pagination, /<button[^>]*type="button"/)
  assert.match(pagination, /aria-current="page"/)
  const next = renderControl(<PaginationNext disabled />)
  assert.match(next, /aria-label="Next"/)
  assert.match(next, / disabled=""/)
  assert.match(renderControl(<EditableTitleButton title="Xray profile" onEdit={() => {}} />), /<button[^>]*type="button"[^>]*>/)
  assert.equal(renderControl(<EditableTitleButton title="Xray profile" />).includes('<button'), false)
})

test('inline reveal and search actions use named keyboard-focusable buttons', () => {
  const reveal = renderControl(<PasswordInput aria-label="Synthetic secret input" value="fixture-value" onChange={() => {}} />)
  assert.match(reveal, /type="password"/)
  assert.match(reveal, /Show password/)
  assert.doesNotMatch(reveal, /<button[^>]*tabindex="-1"/)
  const search = renderControl(<SearchViewToolbar controls={{ searchQuery: 'Xray', setSearchQuery: () => {},
    isFetching: false, viewMode: 'list', setViewMode: () => {} }} onRefresh={() => {}} />)
  assert.match(search, /aria-label="Find configurations"/)
  assert.match(search, /<button[^>]*type="button"[^>]*aria-label="Clear search"/)
})

test('password input renders without i18n and preserves LTR credentials in an RTL layout', () => {
  const value = renderToStaticMarkup(<div dir="rtl"><PasswordInput value="fixture-value" onChange={() => {}} /></div>)
  assert.match(value, /<input[^>]*type="password"[^>]*dir="ltr"/)
  assert.match(value, /rtl:pl-10 rtl:pr-3/)
  assert.match(value, /absolute end-0 top-0/)
  assert.match(value, /Show password/)
})

test('shared select and help affordances retain their native accessibility contracts', () => {
  const select = renderControl(<Select disabled><SelectTrigger aria-label="Version"><SelectValue placeholder="Select version" /></SelectTrigger></Select>)
  assert.match(select, /role="combobox"/)
  assert.match(select, /aria-expanded="false"/)
  assert.match(select, /aria-label="Version"/)
  assert.match(select, / disabled=""/)
  const tutorial = renderControl(<TutorialLink href="/documentation" />)
  assert.match(tutorial, /<a[^>]*href="\/documentation"/)
  assert.match(tutorial, /aria-label="View tutorial"/)
  assert.match(tutorial, /rel="noopener noreferrer"/)
  assert.doesNotMatch(tutorial, /<button/)
})
