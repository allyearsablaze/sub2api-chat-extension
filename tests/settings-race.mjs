import assert from 'node:assert/strict'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chromium } from 'playwright'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { launchBrowser } = require('./browser.cjs')

const server = await createServer({
  configFile: false,
  plugins: [vue()],
  server: { host: '127.0.0.1', port: 8903, strictPort: true, hmr: false },
})
let browser
try {
  await server.listen()
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`
  browser = await launchBrowser(chromium)
  const page = await browser.newPage()
  const requests = []
  let markFirstRequest
  const firstRequestStarted = new Promise((resolve) => { markFirstRequest = resolve })
  await page.route('**/v1/models', async (route) => {
    const auth = route.request().headers().authorization
    requests.push(auth)
    if (auth?.endsWith('first')) markFirstRequest()
    await new Promise((resolve) => setTimeout(resolve, auth?.endsWith('first') ? 100 : 5))
    await route.fulfill({ json: { data: [{ id: auth?.endsWith('first') ? 'gpt-image-first' : 'gpt-image-second' }] } }).catch(() => {})
  })
  await page.goto(`${origin}/tests/fixtures/settings-race.html`)
  await firstRequestStarted
  await page.locator('.row select').first().selectOption('2')
  await page.waitForTimeout(150)
  const options = await page.locator('.row select').last().locator('option').allTextContents()
  assert.deepEqual(requests, ['Bearer first', 'Bearer second'])
  assert.ok(options.includes('gpt-image-second'))
  assert.ok(!options.includes('gpt-image-first'))
  console.log('PASS image model choices remain current when group changes during a pending request')
} finally {
  await browser?.close().catch(() => {})
  await server.close()
}
