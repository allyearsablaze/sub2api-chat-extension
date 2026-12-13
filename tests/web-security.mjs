import assert from 'node:assert/strict'
import { webFetchTool } from '../src/engine/runtime/tools/web.js'

const blockedUrls = [
  'http://127.0.0.1/',
  'http://10.0.0.1/',
  'http://172.31.1.2/',
  'http://192.168.1.2/',
  'http://169.254.169.254/latest/meta-data/',
  'http://100.64.0.1/',
  'http://0.0.0.0/',
  'http://localhost/',
  'http://printer/',
  'http://router.local/',
  'http://[::1]/',
  'http://[fd00::1]/',
  'http://user:secret@example.com/'
]
for (const url of blockedUrls) {
  await assert.rejects(webFetchTool.handler({ url }), (error) =>
    ['WEB_FETCH_PRIVATE_HOST', 'WEB_FETCH_CREDENTIALS_BLOCKED'].includes(error.code)
  )
}

const originalFetch = globalThis.fetch
try {
  let requestOptions
  globalThis.fetch = async (_url, options) => {
    requestOptions = options
    return new Response('public', { headers: { 'content-type': 'text/plain' } })
  }
  const result = await webFetchTool.handler({ url: 'https://public.example/page' })
  assert.equal(result.content, 'public')
  assert.equal(requestOptions.redirect, 'error')
  assert.equal(requestOptions.credentials, 'omit')

  globalThis.fetch = async (_url, options) => {
    requestOptions = options
    const body = 'x'.repeat(2_000_100)
    return new Response(body, { headers: { 'content-type': 'text/plain' } })
  }
  const capped = await webFetchTool.handler({ url: 'https://public.example/large', max_chars: 500000 })
  assert.equal(capped.truncated, true)
  assert.ok(capped.content.length <= 500000 + 100)
  assert.equal(requestOptions.redirect, 'error')
  assert.equal(requestOptions.credentials, 'omit')

  globalThis.fetch = async () => { throw new TypeError('redirect blocked') }
  await assert.rejects(webFetchTool.handler({ url: 'https://public.example/redirect' }), (error) => error.code === 'WEB_FETCH_FAILED')
} finally {
  globalThis.fetch = originalFetch
}

console.log('PASS web_fetch blocks local/private targets, avoids redirects and caps response reads')
