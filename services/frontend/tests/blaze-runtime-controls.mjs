import assert from 'node:assert/strict'

export async function testBlazeRuntimeControls(browser, origin, ctx) {
  const { makePage, clean, modernMeta, catalog, button, text, blazeNative } = ctx
  const fixture = await makePage(browser, origin, 'blaze-runtime-controls')
  const { page, editor, state, go } = fixture
  const controls = seconds => ({ reload_grace: { mode: seconds === null ? 'default' : 'explicit', seconds: seconds ?? 300 },
    certificate_names: ['synthetic-public-name'], other_certificates: 1 })
  let revision = 2
  let seconds = 12
  const fence = body => assert.equal(body.expected_revision, revision)
  const metadata = () => ({ ...modernMeta, revision })
  await page.route('**/api/core-configurations/blazecore/*/editor-controls', route =>
    route.fulfill({ json: { revision, controls: controls(seconds) } }))
  await page.route('**/api/core-configurations/blazecore/*/editor-document/preview', route => {
    const body = route.request().postDataJSON()
    fence(body)
    assert.equal(body.entry_changes.length, 1)
    assert.equal(body.entry_changes[0].operation, 'reload_grace')
    state.previews.push(body)
    return route.fulfill({ json: { revision, controls: controls(body.entry_changes[0].seconds), base_document: blazeNative,
      document: blazeNative, native_summary: modernMeta.native_summary } })
  })
  await page.route('**/api/core-configurations/blazecore/*/editor-document', route => {
    assert.equal(route.request().method(), 'PUT')
    const body = route.request().postDataJSON()
    fence(body)
    state.writes.push(body)
    seconds = body.entry_changes[0].seconds
    revision += 1
    return route.fulfill({ json: metadata() })
  })
  try {
    await go(catalog + '/' + modernMeta.id + '?tab=advanced')
    await editor.getByText('synthetic-public-name', { exact: true }).waitFor()
    const edit = () => button(editor, 'coreEditor.blaze.graceEdit').click()
    const dialog = page.getByRole('dialog', { name: text('coreEditor.blaze.graceTitle') })
    await edit()
    const input = dialog.getByRole('textbox', { name: text('coreEditor.blaze.graceSeconds') })
    await input.fill('8')
    await page.keyboard.press('Escape')
    const discard = page.getByRole('alertdialog')
    await discard.waitFor()
    await button(discard, 'cancel').click()
    assert.equal(await input.inputValue(), '8')
    await button(dialog, 'cancel').click()
    await discard.getByRole('button', { name: /^discard$/i }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(state.previews.length, 0)
    assert.equal(state.writes.length, 0)
    await edit()
    assert.equal(await input.inputValue(), '12')
    await input.fill('86401')
    assert.ok(await button(dialog, 'coreEditor.blaze.graceStage').isDisabled())
    assert.equal(state.previews.length, 0)
    await input.fill('0')
    await button(dialog, 'coreEditor.blaze.graceStage').click()
    await dialog.waitFor({ state: 'hidden' })
    assert.deepEqual(state.previews.at(-1).entry_changes, [{ operation: 'reload_grace', seconds: 0 }])
    assert.equal(state.writes.length, 0)
    await button(editor, 'save').click()
    await editor.getByText(text('coreEditor.blaze.graceExplicit').replace('{{value}}', '0'), { exact: true }).waitFor()
    assert.equal(state.writes.length, 1)
    await edit()
    await button(dialog, 'coreEditor.blaze.graceReset').click()
    await dialog.waitFor({ state: 'hidden' })
    assert.deepEqual(state.previews.at(-1).entry_changes, [{ operation: 'reload_grace', seconds: null }])
    assert.equal(state.writes.length, 1)
    await button(editor, 'save').click()
    await editor.getByText(text('coreEditor.blaze.graceDefault').replace('{{value}}', '300'), { exact: true }).waitFor()
    assert.equal(state.writes.length, 2)
    assert.ok(!state.reads.some(path => path.includes('private-key')))
    clean(fixture)
  } finally { await page.close() }
}
