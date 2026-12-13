import assert from 'node:assert/strict'
import { readSSE } from '../src/engine/model/http.js'
import { buildOpenAIRequest, streamOpenAI } from '../src/engine/model_provider/openai.js'

const encoder = new TextEncoder()
async function sse(messages, splits = []) {
  const chunks = []
  let offset = 0
  for (const length of splits) {
    chunks.push(encoder.encode(messages.slice(offset, offset + length)))
    offset += length
  }
  if (offset < messages.length) chunks.push(encoder.encode(messages.slice(offset)))
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    }
  })
  const response = new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
  const output = []
  await readSSE(response, (value) => output.push(value))
  return output
}

const crlf = 'data: first\r\n\r\ndata: second line\ndata: joined\r\n\r\ndata: [DONE]\r\n\r\n'
const events = await sse(crlf, [13, 4, 17, 3])
assert.deepEqual(events, [
  { text: 'first' },
  { text: 'second line\njoined' },
  { done: true }
])

const model = { model_id: 'gpt-5' }
const tool = { name: 'lookup', description: 'lookup', parameters: { type: 'object', properties: {} } }
const responseConfig = {
  api: 'responses', api_path: '/responses', base_url: '/v1', api_key: 'test',
  system: 'Be helpful', model, model_params: { max_output_tokens: 256 }, additional_params: {}
}
const history = [
  { role: 'user', content: [{ type: 'text', text: 'What is in this image?' }, { type: 'image', data_url: 'data:image/png;base64,AAAA' }] },
  { role: 'assistant', content: '', tool_calls: [{ id: 'call_1', name: 'lookup', arguments: { q: 'x' } }] },
  { role: 'tool', tool_call_id: 'call_1', name: 'lookup', content: '{"ok":true}' },
]
const built = buildOpenAIRequest(responseConfig, history, [tool])
assert.equal(built.url, '/v1/responses')
assert.equal(built.body.instructions, 'Be helpful')
assert.equal(built.body.messages, undefined)
assert.equal(built.body.input[0].content[1].type, 'input_image')
assert.equal(built.body.input[1].type, 'function_call')
assert.equal(built.body.input[2].type, 'function_call_output')
assert.equal(built.body.tools[0].type, 'function')
assert.equal(built.body.tools[0].function, undefined)
assert.equal(built.body.stream_options, undefined)

const completionsConfig = { ...responseConfig, api: 'completions', api_path: '/chat/completions' }
const completions = buildOpenAIRequest(completionsConfig, history, [tool])
assert.equal(completions.url, '/v1/chat/completions')
assert.ok(Array.isArray(completions.body.messages))
assert.equal(completions.body.tools[0].function.name, 'lookup')

const response = {
  id: 'resp_1',
  status: 'completed',
  output: [
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Found it.' }] },
    { type: 'function_call', id: 'fc_1', call_id: 'call_2', name: 'lookup', arguments: '{"q":"new"}' }
  ],
  usage: { input_tokens: 12, output_tokens: 4 }
}
const streamBody = [
  { type: 'response.output_text.delta', delta: 'Found ' },
  { type: 'response.output_text.delta', delta: 'it.' },
  { type: 'response.output_item.added', output_index: 1, item: { type: 'function_call', id: 'fc_1', call_id: 'call_2', name: 'lookup', arguments: '' } },
  { type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: '{"q":' },
  { type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: '"new"}' },
  { type: 'response.completed', response }
].map((value) => `data: ${JSON.stringify(value)}\n\n`).join('') + 'data: [DONE]\n\n'

const originalFetch = globalThis.fetch
let requestBody
try {
  globalThis.fetch = async (_url, init) => {
    requestBody = JSON.parse(init.body)
    return new Response(streamBody, { headers: { 'content-type': 'text/event-stream' } })
  }
  const deltas = []
  const result = await streamOpenAI({
    config: responseConfig,
    messages: [{ role: 'user', content: 'hello' }],
    tools: [tool],
    onDelta: (delta) => deltas.push(delta)
  })
  assert.equal(requestBody.input[0].content, 'hello')
  assert.equal(result.content, 'Found it.')
  assert.equal(result.usage.input_tokens, 12)
  assert.deepEqual(result.toolCalls[0].arguments, { q: 'new' })
  assert.equal(result.toolCalls[0].id, 'call_2')
  assert.deepEqual(deltas.filter((delta) => delta.type === 'text').map((delta) => delta.text), ['Found ', 'it.'])
} finally {
  globalThis.fetch = originalFetch
}

console.log('PASS SSE framing, Chat Completions compatibility and Responses API text/tool round-trip')
