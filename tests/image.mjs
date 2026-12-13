import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chromium } from 'playwright'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { launchBrowser } = require('./browser.cjs')
import { withImageEditHandles } from '../src/engine/model/message_content.js'
import { buildImageOptions } from '../src/engine/runtime/tools/image_options.js'
import { parseImageResults, imageExtension } from '../src/engine/common/image.js'
import { isImageModel, registerImageTool } from '../src/engine/runtime/tools/image.js'
import { registerImageEditTool } from '../src/engine/runtime/tools/image_edit.js'
import { webFetchTool } from '../src/engine/runtime/tools/web.js'
import { toolRegistry } from '../src/engine/runtime/tools/registry.js'

await assert.rejects(webFetchTool.handler({ url: 'http://127.0.0.1/' }), { code: 'WEB_FETCH_PRIVATE_HOST' })
await assert.rejects(webFetchTool.handler({ url: 'http://169.254.169.254/latest/meta-data/' }), { code: 'WEB_FETCH_PRIVATE_HOST' })
await assert.rejects(webFetchTool.handler({ url: 'http://user:pass@example.com/' }), { code: 'WEB_FETCH_CREDENTIALS_BLOCKED' })
await assert.rejects(webFetchTool.handler({ url: 'http://localhost/' }), { code: 'WEB_FETCH_PRIVATE_HOST' })
await assert.rejects(webFetchTool.handler({ url: 'http://[::1]/' }), { code: 'WEB_FETCH_PRIVATE_HOST' })

const originalFetch = globalThis.fetch
try {
  let requestOptions
  globalThis.fetch = async (_url, options) => {
    requestOptions = options
    return new Response('ok', { headers: { 'content-type': 'text/plain' } })
  }
  const result = await webFetchTool.handler({ url: 'https://public.example/article' })
  assert.equal(result.content, 'ok')
  assert.equal(requestOptions.redirect, 'error')
} finally {
  globalThis.fetch = originalFetch
}

const hint = withImageEditHandles('combine', [
  { is_image: false, file_name: 'notes.txt' },
  { is_image: true, file_name: 'photo.png', image_id: 'img_first' },
  { is_image: true, file_name: 'photo.png' },
  { is_image: true, file_name: 'photo.png', image_id: 'img_third' },
])
assert.match(hint, /edit_image 的 images 数组/)
assert.match(hint, /第 1 张（photo.png）：img_first/)
assert.match(hint, /第 3 张（photo.png）：img_third/)
assert.doesNotMatch(hint, /notes.txt/)

const ctx = { platform: 'openai', model: 'gpt-image-2.6' }
for (const model of ['gpt-image-2.6', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst']) {
  const config = { ...ctx, model }
  registerImageTool(config)
  registerImageEditTool(config)
  for (const name of ['generate_image', 'edit_image']) {
    const tool = toolRegistry.get(name)
    const properties = tool.parameters.properties
    assert.equal(properties.model, undefined)
    assert.equal(properties.svg.properties.model, undefined)
    assert.deepEqual(properties.output_format.enum, ['png', 'jpeg', 'webp', 'gif', 'svg'])
    assert.equal(properties.svg.properties.reasoning.properties.effort.type, 'string')
    assert.ok(tool.description.includes(`「${model}」`))
  }
  const edit = toolRegistry.get('edit_image').parameters
  assert.deepEqual(edit.required, ['images', 'prompt'])
  assert.equal(edit.properties.image, undefined)
  assert.equal(edit.properties.images.type, 'array')
  assert.equal(edit.properties.images.minItems, 1)
  assert.equal(edit.properties.images.maxItems, 16)
  assert.equal(isImageModel(model, 'openai'), true)
  assert.equal(buildImageOptions({ output_format: 'svg' }, config).output_format, 'svg')
}
for (const config of [
  { platform: 'openai', model: 'gpt-image-1' },
  { platform: 'grok', model: 'grok-imagine-image' },
  { platform: 'gemini', model: 'gemini-2.5-flash-image' },
]) {
  registerImageTool(config)
  registerImageEditTool(config)
  const tool = toolRegistry.get('generate_image')
  assert.ok(tool.description.includes(`「${config.model}」`))
  assert.equal(tool.parameters.properties.frame_count, undefined)
  assert.equal(tool.parameters.properties.svg, undefined)
  assert.equal(tool.parameters.properties.model, undefined)
  assert.equal(tool.description.includes('支持请求 SVG'), false)
  if (config.platform === 'openai') assert.deepEqual(tool.parameters.properties.output_format.enum, ['png', 'jpeg', 'webp'])
  else assert.equal(tool.parameters.properties.output_format, undefined)
  assert.equal(toolRegistry.has('edit_image'), config.platform !== 'gemini')
  if (config.platform !== 'gemini') {
    assert.equal(toolRegistry.get('edit_image').parameters.properties.images.maxItems, config.platform === 'grok' ? 3 : 16)
  }
}
registerImageTool(ctx)
assert.ok(toolRegistry.get('generate_image').parameters.properties.frame_count)
console.log('PASS dynamic schemas, configured-model descriptions and capability refresh')

for (const args of [
  { output_format: 'bmp' },
  { output_format: 'png', frame_count: 2 },
  { output_format: 'gif', frame_count: 1.5 },
  { output_format: 'gif', frame_duration_ms: 0 },
  { output_format: 'gif', frame_count: '2' },
  { output_format: 'svg', svg: [] },
  { output_format: 'svg', svg: { reasoning: 'high' } },
  { output_format: 'svg', svg: { ignored: true } },
  { output_format: 'svg', svg: { model: 'gpt-6-astra' } },
  { output_format: 'gif', svg: {} },
]) assert.throws(() => buildImageOptions(args, ctx), { code: 'IMAGE_INVALID_OPTIONS' })
for (const unsupported of [
  { platform: 'openai', model: 'gpt-image-1' },
  { platform: 'grok', model: 'grok-imagine-image' },
  { platform: 'gemini', model: 'gemini-2.5-flash-image' },
]) assert.throws(() => buildImageOptions({ output_format: 'svg' }, unsupported), { code: 'IMAGE_INVALID_OPTIONS' })
assert.deepEqual(buildImageOptions({}, { platform: 'openai', model: 'gpt-image-1' }), {})
const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64')
assert.equal(parseImageResults({ data: [{ b64_json: pngBytes.toString('base64') }] })[0].mime, 'image/png')
assert.equal(parseImageResults({ output_format: 'svg', data: [{ b64_json: pngBytes.toString('base64') }] }, 'svg')[0].mime, 'image/png')
assert.match(parseImageResults({ output_format: 'svg', data: [{ b64_json: pngBytes.toString('base64') }] }, 'svg')[0].format_warning, /实际返回 PNG/)
assert.equal(parseImageResults({ data: [{ url: `data:image/svg+xml;base64,${pngBytes.toString('base64')}` }] })[0].mime, 'image/png')
assert.throws(() => parseImageResults({ data: [{ b64_json: Buffer.from('not an image').toString('base64') }] }), /图片内容/)
assert.equal(parseImageResults({ data: [{ b64_json: Buffer.from('<svg/>').toString('base64') }] })[0].mime, 'image/svg+xml')
assert.equal(imageExtension('image/svg+xml'), 'svg')
assert.equal(imageExtension('image/gif'), 'gif')
console.log('PASS model recognition, parameter validation, MIME precedence and legacy PNG')

const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10" fill="red"/><script>window.svgExecuted=true</script></svg>')
// Two valid one-pixel GIF frames, with infinite loop and a delay for each frame.
const singleGif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
const frame = Buffer.from(singleGif.subarray(19, -1))
frame[3] = 0
frame[4] = 10
const gif = Buffer.concat([singleGif.subarray(0, 19), Buffer.from('21ff0b4e45545343415045322e300301000000', 'hex'), frame, frame, Buffer.from([0x3b])])
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
const fixture = {
  name: 'image-test-fixture',
  resolveId(id) { if (id === '/image-fixture.js') return id },
  load(id) {
    if (id !== '/image-fixture.js') return
    return `
      import * as imageVue from 'vue'
      import SafeImage from '/src/ui/components/SafeImage.vue'
      import ImagePreview from '/src/ui/components/ImagePreview.vue'
      import '/src/ui/styles.css'
      import * as imageTools from '/src/engine/runtime/tools/image.js'
      import * as editTools from '/src/engine/runtime/tools/image_edit.js'
      import * as imageCache from '/src/engine/repository/image_cache.js'
      Object.assign(window, { imageVue, SafeImage, ImagePreview, imageTools, editTools, imageCache })
    `
  },
}
const server = await createServer({ configFile: false, plugins: [vue(), fixture], server: { host: '127.0.0.1', port: 8902, strictPort: true, hmr: false } })
let browser
try {
  await server.listen()
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`
  browser = await launchBrowser(chromium)
  const page = await browser.newPage({ acceptDownloads: true })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route(origin + '/', route => route.fulfill({ contentType: 'text/html', body: '<div id="image-test"></div>' }))
  let response = {}
  const requests = []
  await page.route('**/v1/images/*', async route => {
    requests.push({ url: route.request().url(), type: route.request().headers()['content-type'], body: route.request().postDataBuffer() })
    await route.fulfill({ json: response })
  })
  await page.goto(origin)
  await page.evaluate(() => import('/image-fixture.js'))
  const exposed = await page.evaluate(async () => {
    const { resolveToolNames, toolRegistry } = await import('/src/ui/engine.js')
    const config = { groupId: 1, apiKey: 'local-test', platform: 'openai', model: 'gpt-image-2.6' }
    const results = []
    for (const current of [config, { ...config, model: 'gpt-image-1' }, { ...config, platform: 'gemini', model: 'gemini-2.5-flash-image' }, config]) {
      const names = resolveToolNames({}, { imageConfig: current })
      const tools = toolRegistry.toModelTools(names)
      const image = tools.find(tool => tool.name === 'generate_image')
      results.push({ edit: names.includes('edit_image'), formats: image.parameters.properties.output_format?.enum || [],
        model: image.parameters.properties.model, description: image.description })
    }
    const disabled = resolveToolNames({}, { imageConfig: null })
    return { results, disabled: disabled.includes('generate_image') || disabled.includes('edit_image') }
  })
  assert.deepEqual(exposed.results.map(item => item.formats), [
    ['png', 'jpeg', 'webp', 'gif', 'svg'], ['png', 'jpeg', 'webp'], [], ['png', 'jpeg', 'webp', 'gif', 'svg'],
  ])
  assert.deepEqual(exposed.results.map(item => item.edit), [true, true, false, true])
  assert.ok(exposed.results.every(item => item.model === undefined))
  assert.ok(exposed.results[0].description.includes('「gpt-image-2.6」'))
  assert.ok(exposed.results[1].description.includes('「gpt-image-1」'))
  assert.equal(exposed.disabled, false)
  console.log('PASS UI registration refreshes the actual model tool schema on configuration changes')
  const pngId = await page.evaluate(async dataUrl => (await window.imageCache.cacheImage({ data_url: dataUrl, mime: 'image/png', action: 'upload' })).id, png)
  const run = (operation, args) => page.evaluate(async ({ operation, args }) => {
    const context = { apiKey: 'local-test', platform: 'openai', imageConfig: { apiKey: 'local-test', platform: 'openai', model: 'gpt-image-2.6' }, sessionId: 1, turnId: 'test' }
    const result = operation === 'edit' ? await window.editTools.runImageEdit(args, context) : await window.imageTools.runImageGeneration(args, context)
    return { result, row: await window.imageCache.getImage(result.images[0].id) }
  }, { operation, args })
  async function verifyCard(row, expected, format) {
    await page.evaluate(async row => {
      window.imageApp?.unmount()
      const { createApp, h } = window.imageVue
      window.imageApp = createApp({ render: () => h(window.SafeImage, { entry: { id: row.id }, onPreview: src => { window.previewSource = src } }) })
      window.imageApp.mount('#image-test')
    }, row)
    try {
      await page.waitForFunction(() => document.querySelector('#image-test img')?.naturalWidth > 0, null, { timeout: 5000 })
    } catch (error) {
      console.error(await page.locator('#image-test').innerHTML())
      throw error
    }
    if (process.env.IMAGE_SCREENSHOT_DIR) {
      const { mkdir } = await import('node:fs/promises')
      await mkdir(process.env.IMAGE_SCREENSHOT_DIR, { recursive: true })
      await page.locator('#image-test').screenshot({ path: `${process.env.IMAGE_SCREENSHOT_DIR}/image-card-${format}.png` })
    }
    await page.locator('#image-test img').click()
    assert.equal(await page.evaluate(() => window.previewSource), row.data_url)
    assert.equal(await page.evaluate(() => window.svgExecuted), undefined)
    const pending = page.waitForEvent('download')
    await page.getByRole('button', { name: '下载原图', exact: true }).click()
    const download = await pending
    assert.equal(download.suggestedFilename(), `${row.id}.${format}`)
    const chunks = []
    for await (const chunk of await download.createReadStream()) chunks.push(chunk)
    assert.deepEqual(Buffer.concat(chunks), expected)
  }
  for (const [format, bytes, mime] of [['svg', svg, 'image/svg+xml'], ['gif', gif, 'image/gif']]) {
    response = { output_format: format, data: [{ b64_json: bytes.toString('base64') }] }
    const args = { prompt: `generate ${format}`, output_format: format, ...(format === 'gif' ? { frame_count: 2, frame_duration_ms: 100 } : { svg: { reasoning: { effort: 'high' } } }) }
    const generated = await run('generate', args)
    const body = JSON.parse(requests.at(-1).body)
    assert.equal(body.output_format, format)
    assert.equal(body.model, 'gpt-image-2.6')
    if (format === 'gif') assert.deepEqual([body.frame_count, body.frame_duration_ms], [2, 100])
    else assert.deepEqual(body.svg, args.svg)
    assert.equal(generated.row.mime, mime)
    assert.equal(generated.result.images[0].mime, mime)
    await verifyCard(generated.row, bytes, format)
    if (format === 'gif') {
      const frameCount = await page.evaluate(async dataUrl => {
        const data = await (await fetch(dataUrl)).arrayBuffer()
        const decoder = new ImageDecoder({ data, type: 'image/gif' })
        await decoder.tracks.ready
        const count = decoder.tracks.selectedTrack.frameCount
        const second = await decoder.decode({ frameIndex: 1 })
        second.image.close()
        decoder.close()
        return count
      }, generated.row.data_url)
      assert.equal(frameCount, 2)
    }
    const edited = await run('edit', { ...args, images: [pngId], quality: 'high', complexity: 'low' })
    const request = requests.at(-1)
    const form = await new Request('http://local.test', { method: 'POST', headers: { 'Content-Type': request.type }, body: request.body }).formData()
    assert.equal(form.get('output_format'), format)
    assert.equal(form.get('complexity'), 'low')
    assert.equal(form.get('quality'), 'high')
    assert.equal(form.get('image').name, 'source.png')
    if (format === 'gif') assert.deepEqual([form.get('frame_count'), form.get('frame_duration_ms')], ['2', '100'])
    else assert.deepEqual(JSON.parse(form.get('svg')), args.svg)
    assert.equal(edited.row.mime, mime)
    const read = await page.evaluate(id => window.editTools.runImageRead({ image: id }), edited.row.id)
    assert.equal(read.data_url, edited.row.data_url)
    assert.equal(read.mime, mime)
    const repeated = await run('edit', { ...args, images: [generated.row.id] })
    const repeatRequest = requests.at(-1)
    const repeatForm = await new Request('http://local.test', { method: 'POST', headers: { 'Content-Type': repeatRequest.type }, body: repeatRequest.body }).formData()
    assert.equal(repeatForm.get('image').name, `source.${format}`)
    assert.equal(repeatForm.get('image').type, mime)
    assert.equal(repeated.row.parent_id, generated.row.id)
    await page.reload()
    const stored = await page.evaluate(async id => (await import('/src/engine/repository/image_cache.js')).getImage(id), generated.row.id)
    assert.equal(stored.data_url, generated.row.data_url)
    await page.evaluate(() => import('/image-fixture.js'))
    console.log(`PASS ${format}: generation, edit multipart, IndexedDB reload, preview and byte-exact download`)
  }
  response = { data: [{ b64_json: pngBytes.toString('base64') }] }
  const { second, mask } = await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const mask = canvas.toDataURL()
    const context = canvas.getContext('2d')
    context.fillStyle = 'red'
    context.fillRect(0, 0, 1, 1)
    const second = await window.imageCache.cacheImage({ data_url: canvas.toDataURL(), mime: 'image/png', action: 'upload' })
    return { second, mask }
  })
  const sourceIds = [second.id, pngId]
  const composite = await run('edit', { images: sourceIds, prompt: 'Use the first image as background and the second as reference', n: 1, mask })
  const multiRequest = requests.at(-1)
  assert.equal(new URL(multiRequest.url).pathname, '/v1/images/edits')
  const multiForm = await new Request('http://local.test', { method: 'POST', headers: { 'Content-Type': multiRequest.type }, body: multiRequest.body }).formData()
  const sourceFiles = multiForm.getAll('image[]')
  assert.deepEqual(sourceFiles.map(file => [file.name, file.type]), [['source-1.png', 'image/png'], ['source-2.png', 'image/png']])
  assert.deepEqual(Buffer.from(await sourceFiles[0].arrayBuffer()), Buffer.from(second.data_url.split(',')[1], 'base64'))
  assert.deepEqual(Buffer.from(await sourceFiles[1].arrayBuffer()), pngBytes)
  assert.equal(multiForm.has('image'), false)
  assert.equal(multiForm.get('n'), '1')
  assert.deepEqual(multiForm.getAll('mask').map(file => file.name), ['mask.png'])
  assert.deepEqual(Buffer.from(await multiForm.get('mask').arrayBuffer()), Buffer.from(mask.split(',')[1], 'base64'))
  assert.deepEqual(composite.result.source_ids, sourceIds)
  assert.equal(composite.result.source_id, sourceIds[0])
  assert.equal(composite.row.parent_id, sourceIds[0])
  const requestCount = requests.length
  const validationCodes = await page.evaluate(async ({ pngId, png, sourceIds }) => {
    const codes = []
    for (const [args, platform, model] of [
      [{ images: [] }],
      [{ image: pngId }],
      [{ images: Array(17).fill(pngId) }],
      [{ images: [pngId, png] }],
      [{ images: [pngId, 'img_missingreference'] }],
      [{ images: sourceIds, mask: 'invalid' }],
      [{ images: Array(4).fill(pngId) }, 'grok', 'grok-imagine-image'],
      [{ images: sourceIds }, 'openai', 'dall-e-2'],
    ]) {
      try {
        await window.editTools.runImageEdit({ prompt: 'edit', ...args }, {
          imageConfig: { apiKey: 'local-test', platform: platform || 'openai', model: model || 'gpt-image-2.6' },
        })
        codes.push('unexpected success')
      } catch (error) {
        codes.push(error.code)
      }
    }
    return codes
  }, { pngId, png, sourceIds })
  assert.deepEqual(validationCodes, [
    'IMAGE_BAD_SOURCES', 'IMAGE_BAD_SOURCES', 'IMAGE_BAD_SOURCES', 'IMAGE_BAD_SOURCE',
    'IMAGE_NOT_FOUND', 'IMAGE_BAD_MASK', 'IMAGE_BAD_SOURCES', 'IMAGE_BAD_SOURCES',
  ])
  assert.equal(requests.length, requestCount)
  console.log('PASS multi-image edits: ordered multipart bytes, mask, primary source and invalid input checks')
  for (const operation of ['generate', 'edit']) {
    const locked = await run(operation, { prompt: 'keep configured model', images: [pngId], model: 'gpt-image-2.6-sunburst' })
    assert.equal(locked.result.model, 'gpt-image-2.6')
    assert.equal(locked.row.model, 'gpt-image-2.6')
    const request = requests.at(-1)
    if (operation === 'generate') assert.equal(JSON.parse(request.body).model, 'gpt-image-2.6')
    else {
      const form = await new Request('http://local.test', { method: 'POST', headers: { 'Content-Type': request.type }, body: request.body }).formData()
      assert.equal(form.get('model'), 'gpt-image-2.6')
    }
  }
  const failures = await page.evaluate(async () => {
    const context = { apiKey: 'chat-key', platform: 'openai', model: 'chat-model' }
    const codes = []
    for (const tool of [window.imageTools.runImageGeneration, window.editTools.runImageEdit]) {
      for (const ctx of [context, { ...context, imageConfig: { apiKey: 'image-key', platform: 'openai' } }]) {
        try { await tool({ prompt: 'draw', model: 'arbitrary' }, ctx) } catch (error) { codes.push(error.code) }
      }
    }
    return codes
  })
  assert.deepEqual(failures, ['IMAGE_NO_KEY', 'IMAGE_NO_MODEL', 'IMAGE_NO_KEY', 'IMAGE_NO_MODEL'])
  await page.route('**/v1beta/models/*', async route => {
    requests.push({ url: route.request().url() })
    await route.fulfill({ json: { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: pngBytes.toString('base64') } }] } }] } })
  })
  const geminiResult = await page.evaluate(() => window.imageTools.runImageGeneration({ prompt: 'draw', model: 'wrong-model' }, {
    imageConfig: { apiKey: 'test', platform: 'gemini', model: 'gemini-2.5-flash-image' },
  }))
  assert.equal(geminiResult.model, 'gemini-2.5-flash-image')
  assert.ok(requests.at(-1).url.endsWith('/v1beta/models/gemini-2.5-flash-image:generateContent'))
  console.log('PASS generation/edit/Gemini cannot override configured model; missing configuration fails')
  const reproduction = process.env.IMAGE_REPRO_FILE ? await readFile(process.env.IMAGE_REPRO_FILE) : pngBytes
  for (const operation of ['generate', 'edit']) {
    response = { output_format: 'svg', data: [{ b64_json: reproduction.toString('base64') }] }
    const generated = await run(operation, { prompt: 'SVG', output_format: 'svg', images: [pngId] })
    assert.equal(generated.row.mime, 'image/png')
    assert.match(generated.result.warnings[0], /实际返回 PNG/)
    await verifyCard(generated.row, reproduction, 'png')
  }
  const legacy = await page.evaluate(async data => {
    const { db } = await import('/src/engine/repository/db.js')
    const row = { id: 'img_legacy', data_url: `data:image/svg+xml;base64,${data}`, mime: 'image/svg+xml' }
    await db.put('image_cache', row)
    return window.imageCache.getImage(row.id)
  }, reproduction.toString('base64'))
  assert.equal(legacy.mime, 'image/png')
  await verifyCard(legacy, reproduction, 'png')
  console.log('PASS mislabeled PNG: generation/edit warnings, original bytes and legacy cache preview/download')

  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport)
    const mountPreview = () => page.evaluate(src => {
      window.previewApp?.unmount()
      const mount = document.querySelector('#preview-test') || document.body.appendChild(Object.assign(document.createElement('div'), { id: 'preview-test' }))
      const { createApp, h, ref } = window.imageVue
      window.previewApp = createApp({ setup() {
        const open = ref(true)
        return () => open.value ? h(window.ImagePreview, { src, onClose: () => { open.value = false } }) : null
      } })
      window.previewApp.mount(mount)
    }, legacy.data_url)
    await mountPreview()
    await page.waitForFunction(() => document.querySelector('.image-stage img')?.naturalWidth > 0)
    const image = await page.locator('.image-stage img').boundingBox()
    assert.ok(image.width <= Math.min(900, viewport.width - 24))
    assert.ok(image.height <= viewport.height * .7 + 1)
    if (process.env.IMAGE_SCREENSHOT_DIR) {
      await page.screenshot({ path: `${process.env.IMAGE_SCREENSHOT_DIR}/preview-${viewport.width}.png` })
    }
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'detached' })
    await mountPreview()
    await page.getByRole('button', { name: '关闭预览' }).click()
    await page.getByRole('dialog').waitFor({ state: 'detached' })
    await mountPreview()
    await page.locator('.image-overlay').click({ position: { x: 2, y: 2 } })
    await page.getByRole('dialog').waitFor({ state: 'detached' })
  }
  console.log('PASS desktop/mobile preview bounds, Esc, close button and backdrop close')
  await page.route('**/upstream-image', route => route.fulfill({ contentType: 'image/svg+xml', body: reproduction }))
  response = { data: [{ url: `${origin}/upstream-image` }] }
  const remoteImage = await run('generate', { prompt: 'svg', output_format: 'svg' })
  assert.equal(remoteImage.row.mime, 'image/png')
  assert.match(remoteImage.result.warnings[0], /实际返回 PNG/)
  await verifyCard(remoteImage.row, reproduction, 'png')
  console.log('PASS remote image actual-byte validation')
  response = { data: [{ url: `data:image/gif;base64,${gif.toString('base64')}` }] }
  assert.equal((await run('generate', { prompt: 'gif', output_format: 'gif' })).row.mime, 'image/gif')
  console.log('PASS data URL response MIME')
  await page.route('**/download-failure', route => route.fulfill({ status: 403, body: 'denied' }))
  await page.evaluate(() => {
    const { createApp, h } = window.imageVue
    createApp({ render: () => h(window.SafeImage, { entry: { src: '/download-failure' } }) }).mount('#image-test')
  })
  await page.getByRole('button', { name: '下载原图', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('.download-error')?.textContent.includes('HTTP 403'))
  console.log('PASS download failure displays error')
  assert.deepEqual(errors, [], 'browser runtime errors')
} finally {
  await browser?.close()
  await server.close()
}
