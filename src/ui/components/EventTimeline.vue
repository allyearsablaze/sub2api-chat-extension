<template>
  <div class="timeline">
    <div v-for="(row, ti) in turnRows" :key="row.turnId || ti" class="turn">
      <template v-for="(item, ii) in row.items" :key="item.event?.id || `${ti}-${ii}`">
        <div v-if="item.kind === 'user'" class="user-row" :class="{ append: item.isAppend }">
          <div class="user-bubble">
            <div class="bubble-header">
              <span>你</span>
              <span v-if="item.isAppend" class="append-label">补充消息</span>
              <span class="bubble-time">{{ formatClock(item.event.created_at) }}</span>
            </div>
            <div v-if="textOf(item.event)" class="bubble-text">{{ textOf(item.event) }}</div>
            <div v-if="eventImages(item.event).length" class="bubble-images">
              <figure v-for="(src, i) in eventImages(item.event)" :key="i">
                <img :src="src" loading="lazy" @click="$emit('preview', src)" />
              </figure>
            </div>
            <div v-if="eventFiles(item.event).length" class="bubble-files">
              <span v-for="(file, i) in eventFiles(item.event)" :key="i" class="file-chip">📄 {{ file.file_name }}</span>
            </div>
          </div>
        </div>

        <div v-else-if="item.kind === 'timeline'" class="assistant-track">
          <div class="assistant-label" aria-label="助手">
            <span class="assistant-avatar">✦</span>
            <span>助手</span>
          </div>
          <div class="assistant-messages">
            <template v-for="block in item.blocks" :key="blockKey(block)">
              <ActivityGroup
                v-if="block.kind === 'activity'"
                :activity="block"
                :active="row.active"
                @preview="$emit('preview', $event)"
                @activity-toggle="$emit('activity-toggle')"
              />

              <div v-else-if="block.kind === 'reply'" class="reply-body">
                <div v-if="block.closing" class="closing-tag">收尾</div>
                <div class="markdown" v-html="renderMarkdown(block.text)"></div>
                <span v-if="row.active && block.status === 'running'" class="cursor"></span>
                <div v-if="block !== row.footerReply && isCopyableReply(block)" class="reply-actions">
                  <button
                    class="mini-btn ghost copy-btn"
                    type="button"
                    :aria-label="copyLabel(block)"
                    @click="copyReply(block)"
                  >{{ copyLabel(block) }}</button>
                </div>
              </div>

              <div v-else-if="block.kind === 'note'" class="note-row">{{ block.text }}</div>

              <div v-else-if="block.kind === 'error'" class="error-message">
                <div class="error-title">{{ block.cancelled ? '已取消' : '执行失败' }}</div>
                <div class="simple-text err">{{ block.text }}</div>
                <button class="mini-btn" @click="$emit('retry-turn', row.turnId)">重试本轮</button>
              </div>
            </template>
          </div>
        </div>
      </template>

      <div v-if="row.hasFooter" class="turn-foot">
        <button
          v-if="row.footerReply"
          class="mini-btn ghost copy-btn"
          type="button"
          :aria-label="copyLabel(row.footerReply)"
          @click="copyReply(row.footerReply)"
        >{{ copyLabel(row.footerReply) }}</button>
        <button class="mini-btn ghost" type="button" @click="$emit('delete-turn', row.turnId)">删除本轮</button>
        <span v-if="row.usage" class="usage-chip" :title="usageTitle(row.usage)">
          <span class="usage-total">{{ formatTokenUsage(totalTokenUsage(row.usage)) }}</span>
          <span v-if="usageText(row.usage)" class="usage-detail">{{ usageText(row.usage) }}</span>
          <em v-if="row.usage.estimated" class="usage-est">估算</em>
        </span>
      </div>
    </div>
    <div v-if="copiedBlockId" class="copy-live" role="status" aria-live="polite">回复已复制</div>
    <dialog ref="copyDialog" class="copy-dialog" aria-label="手动复制回复" @close="clearManualCopy">
      <p>浏览器未允许自动写入剪贴板。回复的原始 Markdown 已选中，请手动复制。</p>
      <textarea ref="copyField" aria-label="回复的原始 Markdown" rows="8" readonly></textarea>
      <form method="dialog"><button class="mini-btn">关闭</button></form>
    </dialog>
  </div>
</template>

<script setup>
import { computed, ref, onBeforeUnmount } from 'vue'
import ActivityGroup from './ActivityGroup.vue'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { turnUsage, totalTokenUsage, formatTokenUsage, usageRows, groupTurnItems } from '../timeline.js'

const props = defineProps({
  turns: { type: Array, default: () => [] },
  activeTurnId: { type: [String, Number], default: null },
})
defineEmits(['preview', 'retry-turn', 'delete-turn', 'activity-toggle'])

const turnRows = computed(() => props.turns.map((turn) => {
  const hasFooter = !!turn.turnId && turn.turnId !== 'unknown'
  const usage = turnUsage(turn)
  return {
    turnId: turn.turnId,
    active: turn.turnId === props.activeTurnId,
    items: groupTurnItems(turn.items),
    hasFooter,
    footerReply: hasFooter ? turn.blocks.findLast(isCopyableReply) : null,
    usage: totalTokenUsage(usage) > 0 ? usage : null,
  }
}))

function isCopyableReply(block) {
  return block.kind === 'reply' && !!String(block.text || '').trim() && !block.toolCalls?.length && block.status !== 'running'
}

const copiedBlockId = ref('')
const copyDialog = ref(null)
const copyField = ref(null)
let copyResetTimer = null
let seq = 0
const keyCache = new WeakMap()

function blockKey(block) {
  if (!block || typeof block !== 'object') return `k${seq++}`
  if (keyCache.has(block)) return keyCache.get(block)
  const key = block.id ?? `b${seq++}`
  keyCache.set(block, key)
  return key
}

function textOf(event) {
  if (typeof event?.original_text === 'string') return event.original_text
  const content = event?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.filter((part) => part?.type === 'text').map((part) => part.text).join('\n')
  if (content && typeof content === 'object') return content.text || JSON.stringify(content)
  return event?.summary || ''
}
function eventImages(event) {
  return Array.isArray(event?.attachments)
    ? event.attachments.filter((item) => item?.is_image && item.data_url).map((item) => item.data_url)
    : []
}
function eventFiles(event) {
  return Array.isArray(event?.attachments) ? event.attachments.filter((item) => item && !item.is_image) : []
}
function pad2(value) { return String(value).padStart(2, '0') }
function formatClock(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}
function renderMarkdown(text) {
  const raw = String(text || '')
  if (!raw) return ''
  try {
    return DOMPurify.sanitize(marked.parse(raw, { breaks: true, gfm: true, async: false }), { USE_PROFILES: { html: true } })
  } catch (_) {
    return DOMPurify.sanitize(raw.replace(/</g, '&lt;'))
  }
}
function copyLabel(block) {
  return copiedBlockId.value === blockKey(block) ? '已复制' : '复制'
}
function clipboardBlocked() {
  const policy = document.permissionsPolicy ?? document.featurePolicy
  const features = policy?.features?.()
  if (features && !features.includes('clipboard-write')) return false
  return policy?.allowsFeature?.('clipboard-write') === false
}
function clearManualCopy() {
  if (copyField.value && !copyDialog.value?.open) copyField.value.value = ''
}
function showManualCopy(text) {
  const dialog = copyDialog.value
  const field = copyField.value
  if (!dialog || !field) return
  copiedBlockId.value = ''
  field.value = text
  dialog.showModal()
  field.focus({ preventScroll: true })
  field.select()
}
function copyWithSelection(text) {
  const focus = document.activeElement
  const field = document.createElement('textarea')
  field.value = text
  field.readOnly = true
  Object.assign(field.style, { position: 'fixed', top: '0', left: '0', opacity: '0' })
  document.body.appendChild(field)
  try {
    field.focus({ preventScroll: true })
    field.select()
    return document.execCommand('copy')
  } finally {
    field.remove()
    focus?.focus({ preventScroll: true })
  }
}
async function copyReply(block) {
  const text = String(block.text || '')
  if (clipboardBlocked()) {
    showManualCopy(text)
    return
  }
  let copied
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      copied = true
    } else {
      copied = copyWithSelection(text)
    }
  } catch (_) {
    copied = false
  }
  if (!copied) {
    showManualCopy(text)
    return
  }
  copiedBlockId.value = blockKey(block)
  clearTimeout(copyResetTimer)
  copyResetTimer = setTimeout(() => { copiedBlockId.value = '' }, 1800)
}
onBeforeUnmount(() => clearTimeout(copyResetTimer))

function usageText(usage) {
  if (!usage) return ''
  const pick = (...keys) => {
    for (const key of keys) {
      const value = Number(usage[key])
      if (Number.isFinite(value) && value > 0) return value
    }
    return 0
  }
  const parts = []
  const input = pick('prompt_tokens', 'input_tokens')
  const output = pick('completion_tokens', 'output_tokens')
  const cacheRead = pick('cache_read_input_tokens', 'cached_input_tokens')
  const cacheWrite = pick('cache_creation_input_tokens')
  const reasoning = pick('reasoning_tokens')
  if (input) parts.push(`入 ${input}`)
  if (output) parts.push(`出 ${output}`)
  if (cacheRead) parts.push(`缓存 ${cacheRead}`)
  if (cacheWrite) parts.push(`写缓存 ${cacheWrite}`)
  if (reasoning) parts.push(`推理 ${reasoning}`)
  if (usage.estimated && usage.estimated_tokens) parts.push(`约 ${usage.estimated_tokens}`)
  return parts.join(' · ')
}
function usageTitle(usage) {
  const rows = usageRows(usage)
  return rows.map((row) => `${row.key}: ${row.value}`).join('\n')
}
</script>

<style scoped>
.timeline { display: flex; flex-direction: column; gap: 38px; }
.turn { display: flex; flex-direction: column; gap: 16px; }
.user-row { display: flex; justify-content: flex-end; padding-left: 14%; }
.user-bubble { width: fit-content; max-width: min(78%, 680px); padding: 10px 14px 12px; border: 1px solid var(--border); border-radius: 14px 14px 4px 14px; background: var(--panel); color: var(--text); box-shadow: var(--shadow-sm); white-space: pre-wrap; overflow-wrap: anywhere; }
.bubble-header { display: flex; align-items: center; gap: 8px; margin-bottom: 5px; color: var(--muted); font-size: 10px; font-weight: 600; }
.bubble-time { margin-left: auto; font-size: 10px; font-weight: 400; font-variant-numeric: tabular-nums; }
.append-label { padding: 0 6px; border: 1px solid var(--border); border-radius: 999px; font-weight: 500; }
.user-row.append .user-bubble { border-style: dashed; }
.bubble-text { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.65; }
.bubble-images, .bubble-files { display: flex; flex-wrap: wrap; gap: 7px; margin-top: 8px; }
.bubble-images figure { margin: 0; overflow: hidden; border: 1px solid var(--border); border-radius: 8px; }
.bubble-images img { display: block; max-width: 230px; max-height: 230px; object-fit: cover; cursor: zoom-in; }
.file-chip { padding: 3px 8px; border: 1px solid var(--border); border-radius: 7px; background: var(--panel-2); color: var(--text-2); font-size: 11px; }
.assistant-track { display: grid; grid-template-columns: 30px minmax(0, 1fr); align-items: start; gap: 12px; }
.assistant-label { display: flex; flex-direction: column; align-items: center; gap: 5px; padding-top: 1px; color: var(--muted); font-size: 9px; }
.assistant-avatar { display: grid; width: 28px; height: 28px; place-items: center; border: 1px solid color-mix(in srgb, var(--accent) 28%, var(--border)); border-radius: 9px; background: var(--accent-soft); color: var(--accent); font-size: 14px; box-shadow: var(--shadow-sm); }
.assistant-messages { display: flex; flex-direction: column; min-width: 0; gap: 10px; }
.reply-body { min-width: 0; color: var(--text); }
.activity-note { min-width: 0; padding: 0; color: var(--text); }
.markdown { width: 100%; max-width: 820px; color: var(--text); font-size: 14px; line-height: 1.75; overflow-wrap: anywhere; }
.markdown :deep(p) { margin: 0 0 .72em; }
.markdown :deep(p:last-child) { margin-bottom: 0; }
.markdown :deep(h1), .markdown :deep(h2), .markdown :deep(h3), .markdown :deep(h4) { margin: .15em 0 .48em; color: var(--text); font-weight: 650; line-height: 1.4; }
.markdown :deep(h1) { font-size: 1.35em; }
.markdown :deep(h2) { font-size: 1.2em; }
.markdown :deep(h3) { font-size: 1.08em; }
.markdown :deep(ul), .markdown :deep(ol) { margin: .45em 0 .7em; padding-left: 1.55em; }
.markdown :deep(li) { padding-left: .1em; margin: .22em 0; }
.markdown :deep(li > p) { margin: 0; }
.markdown :deep(pre) { max-width: 100%; margin: .7em 0; padding: 12px 14px; overflow: auto; border: 1px solid var(--border); border-radius: 9px; background: var(--code-bg); font-size: 12.5px; line-height: 1.55; }
.markdown :deep(code) { padding: 1px 5px; border-radius: 4px; background: var(--code-bg); font: .9em ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.markdown :deep(pre code) { padding: 0; background: none; font-size: inherit; }
.markdown :deep(blockquote) { margin: .65em 0; padding: .2em 0 .2em 12px; border-left: 3px solid var(--border-strong); color: var(--muted); }
.markdown :deep(a) { color: var(--accent); text-decoration: none; }
.markdown :deep(a:hover) { text-decoration: underline; }
.markdown :deep(table) { display: block; max-width: 100%; margin: .7em 0; overflow-x: auto; border-collapse: collapse; font-size: 13px; }
.markdown :deep(th), .markdown :deep(td) { padding: 5px 10px; border: 1px solid var(--border); text-align: left; }
.markdown :deep(th) { background: var(--code-bg); font-weight: 600; }
.markdown :deep(hr) { margin: 1em 0; border: 0; border-top: 1px solid var(--border); }
.markdown :deep(img) { max-width: 100%; border-radius: 8px; }
.closing-tag { display: inline-block; margin-bottom: 6px; padding: 1px 7px; border: 1px solid var(--border); border-radius: 5px; color: var(--muted); font-size: 10px; }
.reply-actions { display: flex; justify-content: flex-start; margin-top: 6px; }
.copy-btn { opacity: .45; transition: opacity .15s; }
.reply-body:hover .copy-btn, .turn-foot:hover .copy-btn, .copy-btn:focus-visible { opacity: 1; }
.cursor::after { color: var(--accent); content: '▍'; animation: blink 1s steps(1) infinite; }
@keyframes blink { 50% { opacity: 0; } }
.row-head { display: flex; align-items: center; gap: 9px; width: 100%; padding: 8px 10px; border: 1px solid var(--border); border-radius: 10px; background: var(--panel); color: var(--text-2); text-align: left; box-shadow: var(--shadow-sm); }
.row-icon { display: grid; flex: 0 0 25px; height: 25px; place-items: center; border: 1px solid transparent; border-radius: 8px; background: var(--accent-soft); color: var(--accent); font-size: 12px; }
.row-title { font-size: 12px; font-weight: 600; }
.row-body { padding: 6px 10px 4px; }
.simple-text { max-height: 420px; padding: 11px 13px; overflow: auto; border: 1px solid var(--border); border-radius: 9px; background: var(--panel-2); color: var(--text-2); font-size: 13px; white-space: pre-wrap; overflow-wrap: anywhere; }
.simple-text.err, .error-title { color: var(--err); }
.error-message { display: flex; flex-direction: column; align-items: flex-start; gap: 7px; }
.error-title { font-size: 12px; font-weight: 650; }
.note-row { color: var(--muted); font-size: 12px; }
.turn-foot { display: flex; align-items: center; min-width: 0; gap: 6px; padding-left: 42px; white-space: nowrap; }
.turn-foot .mini-btn { flex: none; }
.usage-chip { display: inline-flex; align-items: baseline; min-width: 0; gap: 6px; padding: 2px 9px; border: 1px solid var(--border); border-radius: 999px; background: var(--panel); color: var(--muted); font-size: 11px; }
.usage-total { flex: none; color: var(--text-2); font-weight: 600; }
.usage-est { flex: none; padding-left: 5px; border-left: 1px solid var(--border); color: var(--warn); font-size: 10px; font-style: normal; }
.usage-detail { min-width: 0; overflow: hidden; text-overflow: ellipsis; opacity: .85; }
.mini-btn { padding: 3px 9px; border: 1px solid var(--border); border-radius: 7px; background: var(--panel); color: var(--text-2); font-size: 12px; cursor: pointer; }
.mini-btn:hover { border-color: var(--accent); color: var(--accent); }
.mini-btn.ghost { border-color: transparent; background: transparent; color: var(--muted); }
.copy-live { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; }
.copy-dialog { width: min(560px, calc(100% - 32px)); padding: 16px; border: 1px solid var(--border); border-radius: 12px; background: var(--panel); color: var(--text); box-shadow: var(--shadow); }
.copy-dialog::backdrop { background: rgb(0 0 0 / 40%); }
.copy-dialog p { margin: 0 0 10px; font-size: 13px; }
.copy-dialog textarea { display: block; width: 100%; padding: 8px; border: 1px solid var(--border); border-radius: 6px; background: var(--panel-2); color: var(--text); resize: vertical; }
.copy-dialog form { display: flex; justify-content: flex-end; margin-top: 10px; }
@media (max-width: 760px) {
  .timeline { gap: 30px; }
  .turn { gap: 13px; }
  .assistant-track { grid-template-columns: 25px minmax(0, 1fr); gap: 8px; }
  .assistant-messages { gap: 8px; }
  .activity-note .markdown { font-size: 13px; }
  .user-bubble { max-width: 92%; }
  .turn-foot { padding-left: 33px; }
}
</style>
