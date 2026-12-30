// Run from services/frontend with Playwright Chromium installed.
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'

const directory = 'public/statics/favicon'
const svg = await readFile(`${directory}/waylane.svg`)
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })

async function renderIcon(size, { maskable = false, opaque = false } = {}) {
  const page = await browser.newPage({ viewport: { width: size, height: size } })
  // Keep the entire mark inside the maskable icon's central safe circle.
  await page.setContent(`
    <body style="margin:0;display:grid;place-items:center;height:100vh;background:${opaque ? '#0A1928' : 'transparent'}">
      <img width="${maskable ? 400 : size}" src="data:image/svg+xml;base64,${svg.toString('base64')}" alt="">
    </body>`)
  await page.locator('img').evaluate(image => image.decode())
  const name = maskable ? 'waylane-maskable' : 'waylane'
  await page.screenshot({ path: `${directory}/${name}-${size}.png`, omitBackground: !opaque })
  await page.close()
}

try {
  await renderIcon(32)
  await renderIcon(180, { opaque: true })
  await renderIcon(192)
  await renderIcon(512)
  await renderIcon(512, { maskable: true, opaque: true })
} finally {
  await browser.close()
}
