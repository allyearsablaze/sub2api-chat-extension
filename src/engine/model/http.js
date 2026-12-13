/**
 * 通用 HTTP 与 SSE 读取工具。
 */

export function joinUrl(base, path) {
  const left = String(base || '').replace(/\/+$/, '')
  const right = String(path || '')
  if (!right) return left
  if (/^https?:\/\//i.test(right)) return right
  return `${left}/${right.replace(/^\/+/, '')}`
}

function dispatchSseBlock(block, onMessage) {
  const data = []
  for (const line of block.split('\n')) {
    if (!line || line.startsWith(':')) continue
    const colon = line.indexOf(':')
    const field = colon < 0 ? line : line.slice(0, colon)
    if (field !== 'data') continue
    let value = colon < 0 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    data.push(value)
  }
  if (!data.length) return
  const payload = data.join('\n')
  if (payload === '[DONE]') {
    onMessage({ done: true })
    return
  }
  try {
    onMessage({ data: JSON.parse(payload) })
  } catch (_) {
    onMessage({ text: payload })
  }
}

export async function readSSE(response, onMessage) {
  if (!response.body) return
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done })
    // Keep a trailing CR until the next chunk so a split CRLF is not treated as two delimiters.
    let trailingCr = false
    if (!done && buffer.endsWith('\r')) {
      trailingCr = true
      buffer = buffer.slice(0, -1)
    }
    buffer = buffer.replace(/\r\n?/g, '\n') + (trailingCr ? '\r' : '')
    let index = buffer.indexOf('\n\n')
    while (index >= 0) {
      const block = buffer.slice(0, index)
      buffer = buffer.slice(index + 2)
      dispatchSseBlock(block, onMessage)
      index = buffer.indexOf('\n\n')
    }
    if (done) break
  }
  if (buffer.trim()) dispatchSseBlock(buffer, onMessage)
}

export async function readJsonOrSSE(response, onMessage) {
  const contentType = response.headers.get('content-type') || ''
  if (contentType.toLowerCase().includes('text/event-stream')) {
    await readSSE(response, onMessage)
    return 'sse'
  }
  const payload = await response.json()
  onMessage({ data: payload, whole: true })
  return 'json'
}
