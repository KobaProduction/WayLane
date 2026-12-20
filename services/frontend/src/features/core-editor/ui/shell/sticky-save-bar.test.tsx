import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { StickySaveBar } from './sticky-save-bar'

const noop = () => {}

function discardButton(saving: boolean, onDiscard?: () => void) {
  const html = renderToStaticMarkup(
    <StickySaveBar dirty saving={saving} onDiscard={onDiscard} onSave={noop} onCancel={noop} />,
  )
  const button = html.match(/<button[^>]*>/)?.[0]
  assert.ok(button)
  return button
}

test('discard is disabled while a fragment owns edits or the document is saving', () => {
  assert.match(discardButton(false), /disabled/)
  assert.match(discardButton(true, noop), /disabled/)
  assert.doesNotMatch(discardButton(false, noop), / disabled=/)
})
