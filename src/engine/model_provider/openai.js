import { joinUrl, readJsonOrSSE } from '../model/http.js'
import { AppError } from '../common/errors.js'

function toWireMessages(messages, system, config = {}) {
  const wire = []
  if (system) wire.push({ role: 'system', content: system })
  for (const message of messages) {
    if (message.role === 'tool') {
      wire.push({
        role: 'tool',
        tool_call_id: message.tool_call_id,
        content: typeof message.content === 'string' ? message.content : JSON.stringify(message.content)
      })
      continue
    }
    if (message.role === 'assistant') {
      const item = { role: 'assistant', content: message.content || '' }
      if (Array.isArray(message.tool_calls) && message.tool_calls.length) {
        item.content = message.content || null
        item.tool_calls = message.tool_calls.map((call) => ({
          id: call.id,
          type: 'function',
          function: {
            name: call.name,
            arguments:
              typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments || {})
          }
        }))
      }
      // 部分推理模型（Kimi / GLM / DeepSeek 等）在工具往返时要求回传 reasoning_content
      if (message.reasoning && config.provider_config?.reasoning_passthrough) {
        item.reasoning_content = message.reasoning
      }
      wire.push(item)
      continue
    }
    if (Array.isArray(message.content)) {
      wire.push({
        role: message.role,
        content: message.content.map((part) =>
          part?.type === 'image'
            ? { type: 'image_url', image_url: { url: part.data_url } }
            : { type: 'text', text: String(part?.text ?? '') }
        )
      })
      continue
    }
    wire.push({ role: message.role, content: message.content })
  }
  return wire
}

/** 将内部消息转换为 Responses API 的 input item 格式。 */
function toResponsesInput(messages = []) {
  const input = []
  for (const message of messages) {
    if (message.role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: message.tool_call_id,
        output: typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? '')
      })
      continue
    }
    if (message.role === 'assistant' && Array.isArray(message.tool_calls) && message.tool_calls.length) {
      for (const call of message.tool_calls) {
        input.push({
          type: 'function_call',
          call_id: call.id,
          name: call.name,
          arguments: typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments || {})
        })
      }
      if (message.content) input.push({ role: 'assistant', content: message.content })
      continue
    }
    if (Array.isArray(message.content)) {
      input.push({
        role: message.role,
        content: message.content.map((part) =>
          part?.type === 'image'
            ? { type: 'input_image', image_url: part.data_url }
            : { type: 'input_text', text: String(part?.text ?? '') }
        )
      })
      continue
    }
    input.push({ role: message.role, content: String(message.content ?? '') })
  }
  return input
}

function functionToolCalls(output = []) {
  return output
    .filter((item) => item?.type === 'function_call')
    .map((item) => {
      let args = item.arguments || '{}'
      try { args = JSON.parse(args) } catch (_) { args = { __raw: String(args) } }
      return {
        id: item.call_id || item.id || `call_${item.name || 'function'}`,
        name: item.name || '',
        arguments: args,
        argumentsText: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments || {})
      }
    })
    .filter((call) => call.name)
}

function responseText(response, type) {
  const output = Array.isArray(response?.output) ? response.output : []
  if (type === 'reasoning') {
    return output.filter((item) => item?.type === 'reasoning')
      .flatMap((item) => item.summary || item.content || [])
      .map((item) => typeof item === 'string' ? item : item?.text || '')
      .join('')
  }
  return output.filter((item) => item?.type === 'message')
    .flatMap((item) => Array.isArray(item.content) ? item.content : [])
    .filter((item) => item?.type === 'output_text' || item?.type === 'text')
    .map((item) => item.text || '')
    .join('')
}

export function buildOpenAIRequest(config, messages, tools, options = {}) {
  const params = { ...(config.model_params || {}), ...(config.additional_params || {}), ...(options.params || {}) }
  const isResponses = config.api === 'responses'
  const body = isResponses
    ? {
        model: config.model.model_id,
        input: toResponsesInput(messages),
        stream: options.stream !== false,
        ...params
      }
    : {
        model: config.model.model_id,
        messages: toWireMessages(messages, config.system, config),
        stream: options.stream !== false,
        ...params
      }

  if (isResponses) {
    if (config.system) body.instructions = config.system
    delete body.messages
    delete body.stream_options
    if (tools && tools.length) {
      body.tools = tools.map((tool) => ({
        type: 'function',
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters || { type: 'object', properties: {} }
      }))
      body.tool_choice = options.toolChoice || body.tool_choice || 'auto'
    }
  } else {
    if (tools && tools.length) {
      body.tools = tools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters || { type: 'object', properties: {} }
        }
      }))
      body.tool_choice = options.toolChoice || 'auto'
    }
    if (body.stream && config.provider_config?.stream_options !== false && body.stream_options === undefined) {
      body.stream_options = { include_usage: true }
    }
    if (!body.stream || config.provider_config?.stream_options === false) delete body.stream_options
  }

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${config.api_key}`,
    ...(config.provider_config?.headers || {})
  }
  const fallbackPath = isResponses ? '/responses' : '/chat/completions'
  const configuredPath = typeof config.api_path === 'string' && config.api_path
    ? config.api_path
    : typeof config.api === 'string' && config.api.startsWith('/')
      ? config.api
      : fallbackPath
  const url = joinUrl(config.base_url, configuredPath)
  return { url, headers, body }
}

export async function streamOpenAI({ config, messages, tools, signal, onDelta }) {
  const { url, headers, body } = buildOpenAIRequest(config, messages, tools)
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new AppError(`模型请求失败（HTTP ${response.status}）：${text.slice(0, 500)}`, 'MODEL_HTTP_ERROR', {
      status: response.status
    })
  }

  const result = {
    content: '',
    reasoning: '',
    toolCalls: [],
    usage: null,
    finishReason: null,
    raw: null
  }
  const toolBuffers = new Map()
  const toolBuffersById = new Map()

  const addResponseTool = (item, index = 0) => {
    if (!item || item.type !== 'function_call') return
    const key = item.call_id || item.id || `output_${index}`
    let buffer = toolBuffers.get(key) || (item.id && toolBuffersById.get(item.id))
    if (!buffer) buffer = { id: key, name: '', argumentsText: '' }
    buffer.id = item.call_id || buffer.id
    buffer.name = item.name || buffer.name
    if (typeof item.arguments === 'string' && item.arguments) buffer.argumentsText = item.arguments
    else if (item.arguments && typeof item.arguments === 'object') buffer.argumentsText = JSON.stringify(item.arguments)
    toolBuffers.set(key, buffer)
    if (item.id) toolBuffersById.set(item.id, buffer)
  }

  const collectResponseOutput = (payload) => {
    const responseValue = payload?.response || payload
    if (!responseValue || typeof responseValue !== 'object') return
    if (responseValue.usage) result.usage = responseValue.usage
    if (!result.content) result.content = responseText(responseValue)
    if (!result.reasoning) result.reasoning = responseText(responseValue, 'reasoning')
    const calls = functionToolCalls(responseValue.output)
    if (calls.length) result.toolCalls = calls
  }

  const consumeResponseEvent = (event = {}) => {
    const type = event.type || ''
    if (type === 'response.output_text.delta') {
      const text = String(event.delta || '')
      if (text) {
        result.content += text
        onDelta?.({ type: 'text', text })
      }
    } else if (type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta') {
      const text = String(event.delta || '')
      if (text) {
        result.reasoning += text
        onDelta?.({ type: 'reasoning', text })
      }
    } else if (type === 'response.output_item.added' || type === 'response.output_item.done') {
      addResponseTool(event.item, event.output_index)
    } else if (type === 'response.function_call_arguments.delta') {
      const buffer = toolBuffersById.get(event.item_id)
      if (buffer) buffer.argumentsText += String(event.delta || '')
    } else if (type === 'response.function_call_arguments.done') {
      const buffer = toolBuffersById.get(event.item_id)
      if (buffer && event.arguments) buffer.argumentsText = event.arguments
    } else if (type === 'response.failed') {
      const failure = event.response?.error || event.error || {}
      const error = new AppError(failure.message || 'Responses API 请求失败', 'MODEL_RESPONSE_FAILED', {
        status: failure.status_code || event.response?.status_code || 0
      })
      error.status = failure.status_code || event.response?.status_code || 0
      throw error
    } else if (type === 'response.completed' || type === 'response.incomplete') {
      collectResponseOutput(event.response)
      result.finishReason = event.response?.status || type
    }
  }

  await readJsonOrSSE(response, (message) => {
    if (message.done || !message.data) return
    if (message.whole) {
      result.raw = message.data
      if (config.api === 'responses') {
        collectResponseOutput(message.data)
        if (result.content) onDelta?.({ type: 'text', text: result.content })
        if (result.reasoning) onDelta?.({ type: 'reasoning', text: result.reasoning })
        result.finishReason = message.data.status || null
        return
      }
      const choice = message.data.choices?.[0]
      if (choice) {
        const content = choice.message?.content || ''
        if (content) {
          result.content += content
          onDelta?.({ type: 'text', text: content })
        }
        for (const [index, call] of (choice.message?.tool_calls || []).entries()) {
          toolBuffers.set(index, {
            id: call.id,
            name: call.function?.name,
            argumentsText: call.function?.arguments || ''
          })
        }
        result.finishReason = choice.finish_reason || null
      }
      result.usage = message.data.usage || null
      return
    }
    if (config.api === 'responses') {
      consumeResponseEvent(message.data)
      return
    }
    const chunk = message.data
    if (chunk.usage) result.usage = chunk.usage
    const choice = chunk.choices?.[0]
    if (!choice) return
    const delta = choice.delta || choice.message || {}
    const reasoning = delta.reasoning_content || delta.reasoning
    if (reasoning) {
      result.reasoning += reasoning
      onDelta?.({ type: 'reasoning', text: reasoning })
    }
    if (typeof delta.content === 'string' && delta.content) {
      result.content += delta.content
      onDelta?.({ type: 'text', text: delta.content })
    }
    for (const call of delta.tool_calls || []) {
      const index = call.index ?? 0
      if (!toolBuffers.has(index)) toolBuffers.set(index, { id: '', name: '', argumentsText: '' })
      const buffer = toolBuffers.get(index)
      if (call.id) buffer.id = call.id
      if (call.function?.name) buffer.name = call.function.name
      if (call.function?.arguments) {
        buffer.argumentsText += call.function.arguments
        onDelta?.({ type: 'tool_call_delta', index, text: call.function.arguments })
      }
      if (buffer.id && buffer.name) {
        onDelta?.({ type: 'tool_call_start', index, id: buffer.id, name: buffer.name })
      }
    }
    if (choice.finish_reason) result.finishReason = choice.finish_reason
  })

  if (config.api === 'responses') {
    if (!result.toolCalls.length) {
      const uniqueBuffers = [...new Set(toolBuffers.values())]
      result.toolCalls = uniqueBuffers.map((buffer) => {
        let args = {}
        try { args = buffer.argumentsText ? JSON.parse(buffer.argumentsText) : {} }
        catch (_) { args = { __raw: buffer.argumentsText } }
        return { id: buffer.id, name: buffer.name, arguments: args, argumentsText: buffer.argumentsText }
      }).filter((call) => call.id && call.name)
    }
  } else {
    for (const [index, buffer] of [...toolBuffers.entries()].sort((a, b) => Number(a[0]) - Number(b[0]))) {
      let parsed = {}
      try {
        parsed = buffer.argumentsText ? JSON.parse(buffer.argumentsText) : {}
      } catch (_error) {
        parsed = { __raw: buffer.argumentsText }
      }
      result.toolCalls.push({
        id: buffer.id || `call_${index}`,
        name: buffer.name,
        arguments: parsed,
        argumentsText: buffer.argumentsText
      })
    }
  }

  return result
}

export async function fetchOpenAIModels(config) {
  const headers = {
    Authorization: `Bearer ${config.api_key}`,
    ...(config.provider_config?.headers || {})
  }
  const response = await fetch(joinUrl(config.base_url, '/models'), { headers })
  if (!response.ok) {
    throw new AppError(`拉取模型失败（HTTP ${response.status}）`, 'REMOTE_MODELS_FAILED')
  }
  const payload = await response.json()
  return (payload.data || []).map((item) => ({ id: item.id, display_name: item.id }))
}
