import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createServer, preview } from 'vite'

const directory = process.env.WAYLANE_VISUAL_DIR
export const visualEnabled = Boolean(directory)
const viewports = { desktop: { width: 1440, height: 900 }, tablet: { width: 720, height: 900 }, mobile: { width: 390, height: 844 } }

export async function openFixtureServer(options) {
  const build = process.env.WAYLANE_VISUAL_BUILD
  if (!build) return createServer(options)
  const server = await preview({
    configFile: false, build: { outDir: resolve(build) }, logLevel: 'error',
    preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false },
  })
  return {
    httpServer: server.httpServer,
    listen: async () => {},
    close: async () => new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve())),
  }
}

export async function setupVisualPage(page, size = 'desktop') {
  if (!visualEnabled) return
  await page.setViewportSize(viewports[size])
  await page.clock.setFixedTime(new Date('2026-01-03T13:00:00.000Z'))
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' })
}

function readLayout() {
  const selector = 'main, nav, header, form, [role], h1, h2, h3, button, a, input, select, textarea'
  const px = value => Math.round(value * 100) / 100
  const elements = [...document.querySelectorAll(selector)].flatMap(element => {
    const rect = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    if (!rect.width || !rect.height || style.visibility === 'hidden' || element.closest('[aria-hidden="true"]')) return []
    return [{
      tag: element.tagName.toLowerCase(), role: element.getAttribute('role'),
      label: element.getAttribute('aria-label') ?? (element.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 100),
      state: ['aria-selected', 'aria-expanded', 'aria-checked', 'aria-disabled', 'disabled'].map(key => element.getAttribute(key)),
      rect: [rect.x, rect.y, rect.width, rect.height].map(px),
      font: [style.fontFamily, style.fontSize, style.fontWeight],
    }]
  })
  return {
    hash: location.hash, lang: document.documentElement.lang, direction: document.documentElement.dir,
    theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
    viewport: [innerWidth, innerHeight, devicePixelRatio],
    scroll: [scrollX, scrollY, document.documentElement.scrollWidth, document.documentElement.scrollHeight],
    elements,
  }
}

export async function captureVisual(page, name) {
  if (!visualEnabled || (process.env.WAYLANE_VISUAL_EXTRA && !name.startsWith('extra-'))) return
  await mkdir(directory, { recursive: true })
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  await page.screenshot({ path: join(directory, name + '.png'), animations: 'disabled', caret: 'hide', scale: 'css' })
  const snapshot = {
    browser: page.context().browser()?.version(),
    accessibility: await page.locator('body').ariaSnapshot(),
    layout: await page.evaluate(readLayout),
  }
  await writeFile(join(directory, name + '.json'), JSON.stringify(snapshot, null, 2) + '\n')
  console.log('VISUAL_CAPTURE ' + name)
}
