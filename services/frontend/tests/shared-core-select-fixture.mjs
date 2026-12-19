// Radix Select options live in an open, portal-backed listbox.
export async function openSharedSelect(page, trigger) {
  await trigger.click()
  const listbox = page.getByRole('listbox')
  await listbox.waitFor()
  return listbox
}

export async function closeSharedSelect(page, listbox) {
  await page.keyboard.press('Escape')
  await listbox.waitFor({ state: 'hidden' })
}

export async function chooseSharedSelect(page, trigger, name) {
  const listbox = await openSharedSelect(page, trigger)
  await listbox.getByRole('option', { name, exact: true }).click()
  await listbox.waitFor({ state: 'hidden' })
}
