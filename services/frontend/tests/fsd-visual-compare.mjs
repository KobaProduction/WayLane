import { strict as assert } from 'node:assert'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'

const [before, after, report] = process.argv.slice(2)
assert.ok(before && after && report, 'Usage: node tests/fsd-visual-compare.mjs <before> <after> <report.json>')

const names = async dir => (await readdir(dir)).filter(name => name.endsWith('.json')).sort()
const snap = async (dir, filename) => JSON.parse(await readFile(join(dir, filename), 'utf8'))
const image = async (dir, filename) => 'data:image/png;base64,' + (await readFile(join(dir, filename))).toString('base64')

function summarizeDom(left, right) {
  const accessibilityChanged = left.accessibility !== right.accessibility
  const layoutEqual = JSON.stringify(left.layout) === JSON.stringify(right.layout)
  const { elements: leftElements, ...leftPage } = left.layout
  const { elements: rightElements, ...rightPage } = right.layout
  const layoutPageChanged = JSON.stringify(leftPage) !== JSON.stringify(rightPage)
  const changedPositions = leftElements.reduce((count, item, i) => {
    return count + Number(JSON.stringify(item) !== JSON.stringify(rightElements[i]))
  }, 0)
  return { accessibilityChanged, layoutEqual, layoutPageChanged, leftElements: leftElements.length, rightElements: rightElements.length, changedPositions }
}

const compareInBrowser = async ([beforeData, afterData]) => {
  async function pixels(data) {
    const img = new Image()
    img.src = data
    await img.decode()
    const { naturalWidth: width, naturalHeight: height } = img
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d')
    context.drawImage(img, 0, 0)
    return { width, height, rgba: context.getImageData(0, 0, width, height).data }
  }
  const [a, b] = await Promise.all([pixels(beforeData), pixels(afterData)])
  if (a.width !== b.width || a.height !== b.height) return { compatible: false, sizes: [[a.width, a.height], [b.width, b.height]] }
  let exact = 0
  let material = 0
  let bounds = null
  for (let i = 0; i < a.rgba.length; i += 4) {
    const delta = Math.max(
      Math.abs(a.rgba[i] - b.rgba[i]), Math.abs(a.rgba[i + 1] - b.rgba[i + 1]),
      Math.abs(a.rgba[i + 2] - b.rgba[i + 2]), Math.abs(a.rgba[i + 3] - b.rgba[i + 3]),
    )
    if (delta === 0) continue
    exact++
    if (delta < 8) continue
    material++
    const pixel = i / 4
    const x = pixel % a.width
    const y = Math.floor(pixel / a.width)
    bounds = bounds ? [Math.min(bounds[0], x), Math.min(bounds[1], y), Math.max(bounds[2], x), Math.max(bounds[3], y)] : [x, y, x, y]
  }
  return { compatible: true, exact, material, total: a.width * a.height, bounds }
}
const scenarios = await names(before)
assert.ok(scenarios.length > 0, 'No baseline visual captures')
assert.deepEqual(await names(after), scenarios, 'Screenshot scenario sets differ')
const browser = await chromium.launch().catch(error => {
  if (process.platform !== 'win32') throw error
  return chromium.launch({ channel: 'msedge' })
})
try {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  await page.route('**/*', route => route.abort())
  const results = []
  for (const filename of scenarios) {
    const left = await snap(before, filename)
    const right = await snap(after, filename)
    assert.equal(right.browser, left.browser, filename + ': browser versions differ')
    assert.deepEqual(right.layout.viewport, left.layout.viewport, filename + ': viewports differ')
    const png = filename.replace(/\.json$/, '.png')
    const pixels = await page.evaluate(compareInBrowser, [await image(before, png), await image(after, png)])
    results.push({ scenario: filename.slice(0, -5), ...summarizeDom(left, right), pixels })
  }
  await writeFile(report, JSON.stringify(results, null, 2) + '\n')
  for (const result of results) {
    console.log(JSON.stringify(result))
  }
  if (results.some(result => !result.pixels.compatible || result.pixels.material !== 0 || !result.layoutEqual || result.accessibilityChanged)) {
    process.exitCode = 2
  }
} finally {
  await browser.close()
}
