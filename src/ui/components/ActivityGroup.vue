<template>
  <section class="activity-group" :class="{ expanded: isOpen }">
    <button class="activity-summary" type="button" :aria-expanded="isOpen" @click="isOpen = !isOpen">
      <span class="activity-mark" aria-hidden="true">⟳</span>
      <span class="activity-copy">
        <strong>执行过程</strong>
        <span>{{ summary }}</span>
      </span>
      <span class="activity-state" :class="stateKind">{{ stateLabel }}</span>
      <span class="activity-chevron" aria-hidden="true">{{ isOpen ? '▾' : '▸' }}</span>
    </button>

    <div v-if="isOpen" class="activity-details">
      <section v-for="(block, index) in blocks" :key="entryKey(block, index)" class="activity-entry">
        <template v-if="block.kind === 'reasoning'">
          <button
            class="entry-heading entry-toggle"
            type="button"
            :aria-expanded="isReasoningOpen(entryKey(block, index))"
            @click="toggleReasoning(entryKey(block, index))"
          >
            <span class="entry-icon reasoning-icon">✧</span>
            <strong>思考</strong>
            <span class="entry-summary">{{ excerpt(block.text, 72) }}</span>
            <span class="entry-chevron">{{ isReasoningOpen(entryKey(block, index)) ? '▾' : '▸' }}</span>
          </button>
          <div v-if="isReasoningOpen(entryKey(block, index))" class="reasoning-copy">{{ block.text }}</div>
        </template>

        <div v-else-if="block.kind === 'activity-note'" class="reasoning-copy activity-note-text">{{ block.text }}</div>

        <div v-else-if="block.kind === 'activity-usage' && block.usage" class="reasoning-copy activity-note-text activity-usage">
          {{ usageText(block.usage) }}
        </div>

        <template v-else-if="block.kind === 'tool'">
          <button
            class="entry-heading entry-toggle"
            type="button"
            :aria-expanded="isToolOpen(entryKey(block, index))"
            @click="toggleTool(entryKey(block, index))"
          >
            <span class="entry-icon">⚙</span>
            <strong>{{ block.name || '工具调用' }}</strong>
            <span class="entry-summary">{{ argSummary(block.arguments) }}</span>
            <span v-if="block.status === 'running'" class="spinner"></span>
            <span class="tool-state" :class="toolStatusKind(block.status)">{{ toolStatusLabel(block.status) }}</span>
            <span class="entry-chevron">{{ isToolOpen(entryKey(block, index)) ? '▾' : '▸' }}</span>
          </button>
          <div v-if="isToolOpen(entryKey(block, index))" class="tool-grid">
            <div class="tool-pane">
              <div class="pane-label">参数</div>
              <pre class="pane-code">{{ pretty(block.arguments) }}</pre>
            </div>
            <div class="tool-pane">
              <div class="pane-label">返回</div>
              <pre class="pane-code">{{ prettyResult(block.result) }}</pre>
            </div>
          </div>
          <div v-if="imagesOf(block.result).length" class="tool-images">
            <figure v-for="(entry, imageIndex) in imagesOf(block.result)" :key="imageIndex">
              <SafeImage :entry="entry" @preview="$emit('preview', $event)" />
            </figure>
          </div>
        </template>

        <template v-else-if="block.kind === 'retry'">
          <div class="entry-heading">
            <span class="entry-icon">↻</span>
            <strong>请求重试 ×{{ block.retryCount }}</strong>
            <span v-if="block.delayMs" class="entry-summary">退避 {{ block.delayMs }}ms</span>
          </div>
          <div class="reasoning-copy">
            <span v-if="block.error">原因：{{ block.error }}</span>
          </div>
        </template>
      </section>
    </div>
  </section>
</template>

<script setup>
import { computed, ref } from 'vue'
import SafeImage from './SafeImage.vue'
import { formatTokenUsage, toolStatusKind, totalTokenUsage } from '../timeline.js'

const props = defineProps({
  blocks: { type: Array, default: () => [] },
  usage: { type: Array, default: () => [] },
})
defineEmits(['preview'])

const isOpen = ref(false)
const openReasoning = ref(new Set())
const openTools = ref(new Set())
const summary = computed(() => {
  const parts = []
  if (props.usage.length) {
    const total = props.usage.reduce((sum, usage) => sum + totalTokenUsage(usage), 0)
    const amount = total > 0 ? formatTokenUsage(total) : `${props.usage.length} 次模型调用`
    parts.push(`入 ${props.usage.length} 次 · ${amount}`)
  }
  const thought = props.blocks.find((block) => block.kind === 'reasoning' && block.text)
  if (thought) parts.push(`思考：${excerpt(thought.text, 72)}`)
  const tools = props.blocks.filter((block) => block.kind === 'tool')
  const names = [...new Set(tools.map((block) => block.name || '工具调用'))]
    .slice(0, 2)
  if (tools.length) {
    parts.push(`${names.join('、')}${tools.length > names.length ? ` 等 ${tools.length} 项` : ''}`)
  }
  const retries = props.blocks.filter((block) => block.kind === 'retry').length
  if (retries) parts.push(`重试 ${retries} 次`)
  return excerpt(parts.join(' · '), 96) || '查看模型执行详情'
})
const stateKind = computed(() => {
  if (props.blocks.some((block) => block.kind === 'tool' && block.status === 'failed')) return 'failed'
  if (props.blocks.some((block) => block.kind === 'tool' && block.status === 'running')) return 'processing'
  if (props.blocks.some((block) => block.kind === 'tool' && block.status === 'cancelled')) return 'cancelled'
  return 'completed'
})
const stateLabel = computed(() => ({
  failed: '失败', processing: '进行中', cancelled: '已取消', completed: '已完成',
}[stateKind.value]))

function excerpt(value, limit = 72) {
  const text = String(value || '').replace(/\s+/g, ' ').trim()
  const chars = Array.from(text)
  return chars.length > limit ? `${chars.slice(0, limit).join('')}…` : text
}
function entryKey(block, index) {
  return block.id || `${block.kind}-${index}`
}
function toggleSet(state, key) {
  const next = new Set(state.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  state.value = next
}
function isReasoningOpen(key) { return openReasoning.value.has(key) }
function toggleReasoning(key) { toggleSet(openReasoning, key) }
function isToolOpen(key) { return openTools.value.has(key) }
function toggleTool(key) { toggleSet(openTools, key) }
function toolStatusLabel(status) {
  const kind = toolStatusKind(status)
  if (kind === 'processing') return '运行中'
  if (kind === 'failed') return '失败'
  if (kind === 'cancelled') return '已取消'
  return '已完成'
}
function pretty(value) {
  if (value === undefined || value === null) return '（无）'
  if (typeof value === 'string') return value.length > 6000 ? `${value.slice(0, 6000)}\n…（已截断）` : value
  try {
    const text = JSON.stringify(value, null, 2)
    return text.length > 6000 ? `${text.slice(0, 6000)}\n…（已截断）` : text
  } catch (_) {
    return String(value)
  }
}
function prettyResult(result) {
  if (result && typeof result === 'object' && result.error) return String(result.error)
  return pretty(result)
}
function argSummary(args) {
  if (!args || typeof args !== 'object') return typeof args === 'string' ? args.slice(0, 60) : ''
  return Object.entries(args).slice(0, 2).map(([key, value]) => {
    let text = typeof value === 'string' ? value : JSON.stringify(value)
    if (text && text.length > 48) text = `${text.slice(0, 48)}…`
    return `${key}=${text}`
  }).join(' ')
}
function imagesOf(result) {
  if (!result || typeof result !== 'object') return []
  const out = []
  if (Array.isArray(result.images)) {
    for (const image of result.images) {
      if (!image || typeof image !== 'object') continue
      if (image.data_url || image.url) out.push({ src: image.data_url || image.url })
      else if (image.id) out.push({ id: image.id })
    }
  }
  if (result.data_url) out.push({ src: result.data_url })
  if (!out.length && result.id && /^img_/.test(result.id)) out.push({ id: result.id })
  return out
}
</script>

<style scoped>
.activity-group { overflow: hidden; border: 1px solid var(--border); border-radius: 11px; background: color-mix(in srgb, var(--panel) 78%, var(--panel-2)); box-shadow: var(--shadow-sm); }
.activity-group.expanded { border-color: color-mix(in srgb, var(--border-strong) 72%, var(--border)); }
.activity-summary { display: flex; align-items: center; gap: 10px; width: 100%; padding: 9px 11px; border: 0; background: transparent; color: var(--text-2); text-align: left; cursor: pointer; }
.activity-summary:hover { background: color-mix(in srgb, var(--panel-2) 70%, transparent); }
.activity-mark { flex: 0 0 25px; height: 25px; display: grid; place-items: center; border-radius: 8px; background: var(--panel); color: var(--muted); font-size: 15px; }
.activity-copy { display: flex; align-items: baseline; gap: 9px; flex: 1; min-width: 0; }
.activity-copy strong { color: var(--text-2); font-size: 12px; font-weight: 650; white-space: nowrap; }
.activity-copy > span { min-width: 0; overflow: hidden; color: var(--muted); font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
.activity-state, .tool-state { flex: 0 0 auto; padding: 2px 7px; border: 1px solid var(--border); border-radius: 999px; color: var(--muted); font-size: 10px; }
.activity-state.completed, .tool-state.completed { border-color: color-mix(in srgb, var(--ok) 30%, var(--border)); color: var(--ok); }
.activity-state.failed, .tool-state.failed { border-color: color-mix(in srgb, var(--err) 35%, var(--border)); color: var(--err); }
.activity-state.processing, .tool-state.processing { border-color: color-mix(in srgb, var(--accent) 35%, var(--border)); color: var(--accent); }
.activity-chevron, .entry-chevron { color: var(--muted); font-size: 11px; }
.activity-details { display: flex; flex-direction: column; gap: 9px; padding: 0 10px 10px; }
.activity-entry { padding: 8px 10px; border: 1px solid var(--border); border-radius: 9px; background: var(--panel); }
.entry-heading { display: flex; align-items: center; gap: 8px; min-height: 24px; color: var(--text-2); font-size: 11px; }
.entry-heading strong { flex: 0 0 auto; font-weight: 600; }
.entry-toggle { width: 100%; padding: 0; border: 0; background: transparent; text-align: left; cursor: pointer; }
.entry-toggle:hover .entry-summary { color: var(--text-2); }
.entry-icon { flex: 0 0 22px; height: 22px; display: grid; place-items: center; border-radius: 7px; background: var(--panel-2); color: var(--text-2); }
.reasoning-icon { background: var(--accent-soft); color: var(--accent); }
.entry-summary { flex: 1; min-width: 0; overflow: hidden; color: var(--muted); text-overflow: ellipsis; white-space: nowrap; }
.reasoning-copy { margin: 7px 0 2px 30px; color: var(--text-2); font-size: 12px; line-height: 1.65; white-space: pre-wrap; overflow-wrap: anywhere; }
.tool-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 9px; margin: 8px 0 0 30px; }
.tool-pane { min-width: 0; }
.pane-label { margin-bottom: 4px; color: var(--muted); font-size: 9px; font-weight: 650; letter-spacing: .08em; text-transform: uppercase; }
.pane-code { max-height: 240px; margin: 0; padding: 8px 9px; overflow: auto; border: 1px solid var(--border); border-radius: 7px; background: var(--code-bg); color: var(--text-2); font: 11px/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
.spinner { width: 12px; height: 12px; flex: 0 0 auto; border: 2px solid var(--border-strong); border-top-color: var(--accent); border-radius: 50%; animation: spin .7s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.tool-images { display: flex; flex-wrap: wrap; gap: 8px; margin: 9px 0 0 30px; }
.tool-images figure { margin: 0; overflow: hidden; border: 1px solid var(--border); border-radius: 8px; }
.tool-images img { display: block; max-width: 240px; max-height: 240px; cursor: zoom-in; }
@media (max-width: 720px) {
  .tool-grid { grid-template-columns: 1fr; }
  .activity-copy { flex-direction: column; align-items: flex-start; gap: 1px; }
}
</style>
