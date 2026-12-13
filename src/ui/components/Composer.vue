<template>
  <div class="composer">
   <div class="composer-inner">
    <!-- 执行中 / 排队卡片 -->
    <div v-if="runningTask || queuedTasks.length" class="task-panel">
      <div v-if="runningTask" class="task-card running">
        <span class="task-badge running">处理中</span>
        <span class="task-text" :title="runningTask.content">{{ summary(runningTask) }}</span>
        <span v-if="imageModel" class="task-model">{{ imageModel }}</span>
        <span class="spacer"></span>
        <button class="mini-btn" @click="$emit('stop')">停止</button>
      </div>

      <div v-for="t in queuedTasks" :key="t.id" class="task-card queued">
        <span class="task-badge">排队</span>
        <span class="task-text" :title="t.content">{{ summary(t) }}</span>
        <span class="spacer"></span>
        <button class="mini-btn" @click="startEdit(t)">编辑</button>
        <button class="mini-btn danger" @click="$emit('cancel-queued', t)">取消</button>
      </div>
    </div>

    <!-- 编辑排队消息 -->
    <div v-if="editing" class="edit-sheet">
      <div class="edit-head">
        <span>编辑排队消息</span>
        <button class="mini-btn ghost" @click="editing = null">取消</button>
      </div>
      <textarea v-model="editText" rows="3" @keydown.esc="editing = null"></textarea>
      <div class="edit-actions">
        <button class="mini-btn primary" @click="confirmEdit">保存</button>
      </div>
    </div>

    <!-- 附件预览条 -->
    <div v-if="attachments.length" class="attach-strip">
      <div v-for="a in attachments" :key="a.id" class="attach-chip">
        <img v-if="isImage(a)" :src="a.data_url" alt="" />
        <span v-else class="file-icon">📄</span>
        <div class="chip-copy">
          <span class="chip-name" :title="a.file_name">{{ a.file_name }}</span>
          <span class="chip-size">{{ formatSize(a.size) }}</span>
        </div>
        <button class="chip-x" title="移除" @click="removeAttachment(a.id)">✕</button>
      </div>
    </div>

    <!-- 输入区 -->
          <div class="input-row" :class="{ dragging }" @paste="onPaste" @dragover.prevent="dragging = true" @dragleave="onDragLeave" @drop.prevent="onDrop">
            <textarea
              ref="inputEl"
              v-model="draft"
              rows="1"
              :placeholder="placeholder"
              :disabled="disabled"
              @input="autoGrow"
              @keydown="onKeydown"
            ></textarea>
            <div class="input-actions">
              <button class="icon-btn" title="添加附件" :disabled="disabled" @click="fileInput?.click()">📎</button>
              <input ref="fileInput" class="hidden-file" type="file" multiple @change="onFiles" />
              <span class="tool-separator"></span>
              <span class="composer-shortcut">Shift+Enter 换行</span>
              <span class="spacer"></span>
              <button
                v-if="isRunning"
                class="btn warn"
                title="停止当前生成"
                @click="$emit('stop')"
              >停止</button>
              <button
                class="btn primary"
                :disabled="!canSend"
                :title="isRunning ? '当前回复完成后执行' : '发送'"
                @click="submit"
              >{{ isRunning ? '排队' : '发送' }}</button>
            </div>
          </div>

    <div class="foot-hint">
      <span class="status">{{ statusText }}</span>
      <span class="spacer"></span>
      <span v-if="dragging" class="drop-hint">松开以添加附件</span>
      <span v-else class="kbd-hint">{{ attachmentLoads ? '正在添加附件…' : 'Enter 发送 · Shift+Enter 换行 · 可粘贴图片' }}</span>
    </div>
   </div>
  </div>
</template>

<script setup>
import { ref, computed, nextTick, watch } from 'vue'
import { consumeClipboardAttachments, prepareAttachment, formatSize } from '../attachment.js'

const props = defineProps({
  disabled: { type: Boolean, default: false },
  isRunning: { type: Boolean, default: false },
  runningTask: { type: Object, default: null },
  queuedTasks: { type: Array, default: () => [] },
  imageModel: { type: String, default: '' },
  statusText: { type: String, default: '' },
  placeholder: { type: String, default: '输入消息…' },
})
const emit = defineEmits(['send', 'stop', 'cancel-queued', 'edit-queued'])

const draft = ref('')
const attachments = ref([])
const editing = ref(null)
const editText = ref('')
const dragging = ref(false)
const attachmentLoads = ref(0)
const inputEl = ref(null)
const fileInput = ref(null)

const canSend = computed(() =>
  !props.disabled && attachmentLoads.value === 0 && (draft.value.trim().length > 0 || attachments.value.length > 0)
)

function isImage(a) { return String(a.content_type || '').startsWith('image/') }
function summary(t) {
  const c = String(t?.content || '').replace(/\s+/g, ' ').trim()
  return c || `${(t?.attachment_ids || []).length} 个附件`
}

function autoGrow() {
  const el = inputEl.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = Math.min(el.scrollHeight, 200) + 'px'
}

async function addFiles(files) {
  if (!files.length) return
  attachmentLoads.value += 1
  try {
    for (const f of files) {
      try {
        const a = await prepareAttachment(f)
        if (a) attachments.value.push(a)
      } catch (e) {
        emit('send', { __error: e.message })
      }
    }
  } finally {
    attachmentLoads.value = Math.max(0, attachmentLoads.value - 1)
  }
}

async function onFiles(e) {
  const files = [...(e.target.files || [])]
  e.target.value = ''    // 允许重复选同一文件
  await addFiles(files)
}

async function onPaste(e) {
  const files = consumeClipboardAttachments(e)
  if (files.length) await addFiles(files)
}

function onDrop(e) {
  dragging.value = false
  const files = [...(e.dataTransfer?.files || [])]
  if (files.length) addFiles(files)
}

function onDragLeave(e) {
  if (!e.currentTarget.contains(e.relatedTarget)) dragging.value = false
}

function removeAttachment(id) {
  attachments.value = attachments.value.filter((a) => a.id !== id)
}

function submit() {
  if (!canSend.value) return
  const text = draft.value.trim()
  const attachments_ = attachments.value.slice()
  draft.value = ''
  attachments.value = []
  autoGrow()
  emit('send', { content: text, attachments: attachments_ })
  nextTick(() => {
    autoGrow()
    inputEl.value?.focus()
  })
}

function onKeydown(e) {
  // Let IME composition (notably Chinese/Japanese input) finish before handling Enter.
  if (e.isComposing || e.keyCode === 229) return
  if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
    e.preventDefault()
    submit()
  }
}

function startEdit(t) {
  editing.value = t
  editText.value = t.content || ''
}
function confirmEdit() {
  if (!editing.value) return
  emit('edit-queued', { task: editing.value, content: editText.value.trim() })
  editing.value = null
}

// 供父组件在切换会话时清空草稿
defineExpose({
  clearDraft() {
    draft.value = ''
    attachments.value = []
    editing.value = null
    autoGrow()
  },
  focus() { inputEl.value?.focus() },
})

watch(() => props.disabled, (v) => { if (!v) nextTick(() => autoGrow()) })
</script>

<style scoped>
.composer {
  flex: 0 0 auto;
  border-top: 1px solid var(--border);
  background: color-mix(in srgb, var(--panel) 94%, transparent);
  padding: 14px max(18px, calc((100% - var(--content-width)) / 2)) 12px;
  backdrop-filter: blur(16px);
}
.composer-inner { width: 100%; }

/* 任务状态：像编辑器的活动队列，而不是普通提示条 */
.task-panel { display: flex; flex-direction: column; gap: 5px; margin-bottom: 9px; }
.task-card { display: flex; align-items: center; gap: 8px; padding: 7px 10px; font-size: 12px; border: 1px solid var(--border); border-radius: 9px; background: var(--panel-2); }
.task-card.running { border-color: color-mix(in srgb, var(--accent) 55%, var(--border)); background: var(--accent-soft); }
.task-badge { flex: 0 0 auto; font-size: 10px; padding: 2px 7px; border-radius: 999px; background: var(--border); color: var(--muted); }
.task-badge.running { background: var(--accent); color: var(--accent-fg); }
.task-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-2); }
.task-model { flex: 0 0 auto; font-size: 10px; color: var(--muted); border: 1px solid var(--border); border-radius: 999px; padding: 1px 6px; }
.spacer { flex: 1 1 auto; }
.mini-btn { flex: 0 0 auto; font-size: 11px; padding: 3px 9px; background: var(--panel); color: var(--text-2); border: 1px solid var(--border); border-radius: 7px; cursor: pointer; }
.mini-btn:hover { border-color: var(--accent); color: var(--accent); }
.mini-btn.danger:hover { border-color: var(--err); color: var(--err); }
.mini-btn.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-fg); }
.mini-btn.ghost { border-color: transparent; background: transparent; color: var(--muted); }

.edit-sheet { margin-bottom: 9px; padding: 11px; border: 1px solid var(--accent); border-radius: 10px; background: var(--panel-2); }
.edit-head { display: flex; justify-content: space-between; align-items: center; font-size: 12px; color: var(--muted); margin-bottom: 6px; }
.edit-sheet textarea { width: 100%; resize: vertical; min-height: 60px; padding: 8px 10px; font: inherit; font-size: 13px; background: var(--panel); color: var(--text); border: 1px solid var(--border); border-radius: 8px; outline: none; }
.edit-sheet textarea:focus { border-color: var(--accent); }
.edit-actions { display: flex; justify-content: flex-end; margin-top: 7px; }

/* 附件以文件卡片呈现 */
.attach-strip { display: flex; flex-wrap: wrap; gap: 7px; margin-bottom: 9px; }
.attach-chip { display: flex; align-items: center; gap: 7px; padding: 5px 8px 5px 5px; max-width: 240px; border: 1px solid var(--border); border-radius: 9px; background: var(--panel-2); }
.attach-chip img { width: 34px; height: 34px; object-fit: cover; border-radius: 6px; flex: 0 0 34px; }
.file-icon { width: 34px; text-align: center; font-size: 17px; flex: 0 0 34px; }
.chip-copy { display: flex; flex-direction: column; min-width: 0; }
.chip-name { font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chip-size { font-size: 10px; color: var(--muted); }
.chip-x { flex: 0 0 auto; border: none; background: transparent; color: var(--muted); cursor: pointer; font-size: 11px; padding: 2px 4px; }
.chip-x:hover { color: var(--err); }

/* 输入工作台 */
.input-row { display: flex; flex-direction: column; gap: 5px; align-items: stretch; border: 1px solid var(--border-strong); border-radius: 15px; padding: 10px 11px 8px; background: var(--panel); box-shadow: 0 8px 24px rgba(20, 22, 26, .07); transition: border-color .15s, box-shadow .15s; }
.input-row:focus-within { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 14%, transparent), 0 10px 26px rgba(20, 22, 26, .09); }
.input-row.dragging { border-color: var(--accent); background: var(--accent-soft); }
.input-row textarea { display: block; width: 100%; resize: none; min-height: 60px; max-height: 200px; padding: 5px 4px; line-height: 1.6; background: transparent; color: var(--text); border: none; outline: none; font-family: inherit; font-size: 14px; }
.input-actions { display: flex; align-items: center; gap: 5px; padding-top: 7px; border-top: 1px solid var(--border); }
.tool-separator { width: 1px; height: 20px; margin: 0 3px; background: var(--border); }
.composer-shortcut { color: var(--muted); font-size: 10px; }
.icon-btn { border: none; background: transparent; color: var(--muted); border-radius: 8px; padding: 6px 8px; font-size: 16px; cursor: pointer; }
.icon-btn:hover:not(:disabled) { background: var(--panel-2); color: var(--accent); }
.icon-btn:disabled { opacity: .4; cursor: not-allowed; }
.hidden-file { display: none; }
.btn { font-size: 13px; padding: 7px 16px; border-radius: 9px; border: 1px solid var(--border); background: var(--panel); color: var(--text); cursor: pointer; transition: .15s; }
.btn:disabled { opacity: .45; cursor: not-allowed; }
.btn.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-fg); box-shadow: 0 4px 12px color-mix(in srgb, var(--accent) 24%, transparent); }
.btn.primary:hover:not(:disabled) { filter: brightness(1.08); }
.btn.warn { background: var(--err); border-color: var(--err); color: #fff; }
.foot-hint { display: flex; align-items: center; gap: 8px; margin-top: 7px; padding: 0 3px; font-size: 11px; color: var(--muted); }
.kbd-hint { opacity: .8; }
.drop-hint { color: var(--accent); font-weight: 500; }

@media (max-width: 760px) {
  .composer { padding: 10px 12px; }
  .input-row { border-radius: 13px; }
  .input-row textarea { min-height: 50px; }
  .input-actions { gap: 3px; }
  .composer-shortcut { display: none; }
  .input-actions .btn { padding: 7px 11px; }
  .foot-hint { font-size: 10px; }
}
</style>
