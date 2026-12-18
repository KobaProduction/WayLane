import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'

import { DatePicker } from './date-picker'
import { ListGenerator } from './list-generator'
import { ListGeneratorGrid } from './list-generator-grid'
import { StringArrayPopoverInput } from './string-array-popover-input'
import { StringTagPicker } from './string-tag-picker'

const { listControls } = JSON.parse(readFileSync(new URL('../../../public/statics/locales/en.json', import.meta.url), 'utf8'))
const testI18n = createInstance()
await testI18n.init({
  lng: 'en',
  fallbackLng: 'en',
  resources: { en: { translation: { listControls } } },
  react: { useSuspense: false },
})

function renderFixture(element: ReactNode) {
  return renderToStaticMarkup(<I18nextProvider i18n={testI18n}>{element}</I18nextProvider>)
}

test('field popover triggers retain summaries, accessible names, and controlled disabled state', () => {
  const values = renderFixture(
    <StringArrayPopoverInput
      id="rules"
      aria-describedby="rules-help"
      aria-invalid
      value={['one', 'two', 'three', 'four']}
      placeholder="Values"
      onChange={() => {}}
      disabled
    />,
  )
  assert.match(values, /role="combobox"/)
  assert.match(values, /id="rules"/)
  assert.match(values, /aria-describedby="rules-help"/)
  assert.match(values, /aria-invalid="true"/)
  assert.match(values, /aria-expanded="false"/)
  assert.match(values, / disabled=""/)
  assert.match(values, /one, two, three\.\.\. \(\+1 more\)/)

  const tags = renderFixture(<StringTagPicker mode="multi" options={['known']} valueMulti={['custom']} disabled />)
  assert.match(tags, /role="combobox"/)
  assert.match(tags, /aria-label="Remove custom"/)
  assert.match(tags, /tabindex="0"/)

  const singleTag = renderFixture(<StringTagPicker mode="single" options={['known']} valueSingle=" known " />)
  assert.match(singleTag, />known<\/span>/)
})

test('date triggers retain formatted output, clear accessibility, and endpoint summaries', () => {
  const from = new Date(2026, 5, 11)
  const to = new Date(2026, 5, 14)
  const formatDate = (date: Date) => 'local-day-' + date.getDate()
  const single = renderFixture(<DatePicker mode="single" date={from} open={false} onDateChange={() => {}} formatDate={formatDate} />)
  assert.match(single, /local-day-11/)
  assert.match(single, /role="button" tabindex="0"/)
  assert.match(single, /aria-label="Clear"/)
  const range = renderFixture(<DatePicker mode="range" range={{ from, to }} open={false} onRangeChange={() => {}} formatDate={formatDate} />)
  assert.match(range, /id="date"/)
  assert.match(range, /local-day-11 - local-day-14/)
  assert.match(range, /hidden sm:inline/)
})

function GridCard({ item, selected, selectionControl }: { item: string; selected?: boolean; selectionControl?: ReactNode }) {
  return <article data-selected={String(selected)}>{item}{selectionControl}</article>
}

test('list and grid keep distinct selected rows, visible counts, and accessible selection controls', () => {
  const rows = ['one', 'two']
  const shared = { data: rows, getRowId: (row: string) => row, enableSelection: true, selectedRowIds: ['two'] }
  const grid = renderFixture(<ListGeneratorGrid {...shared} injectSelectionProps renderItem={item => <GridCard item={item} />} />)
  assert.match(grid, /1\/2/)
  assert.match(grid, /data-selected="true">two/)
  assert.match(grid, /data-selected="false">one/)
  assert.match(grid, /aria-label="Select all"/)

  const columns = [
    { id: 'value', header: 'Value', cell: (item: string) => item },
    { id: 'extra', header: 'Details', cell: () => 'Extra value', hideOnMobile: true },
  ]
  const list = renderFixture(<ListGenerator {...shared} columns={columns} />)
  assert.match(list, /aria-label="Select all"/)
  assert.match(list, /aria-label="Expand details" aria-expanded="false"/)
  assert.match(list, /--list-cols-mobile/)
  assert.match(list, /--list-cols-desktop/)
})
