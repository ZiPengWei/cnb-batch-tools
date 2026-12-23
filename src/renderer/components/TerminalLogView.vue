<template>
  <div class="term-log-shell">
    <div
      v-if="showToolbar"
      class="term-log-toolbar"
    >
      <div class="term-log-meta">
        <slot name="toolbar-left">
          <span
            v-if="hint"
            class="term-log-hint"
          >{{ hint }}</span>
          <span
            v-else-if="showCount"
            class="term-log-count wb-mono"
          >{{ normalizedLines.length }} lines</span>
        </slot>
      </div>
      <div class="term-log-actions">
        <span
          v-if="rightMeta"
          class="term-right-meta wb-mono"
        >{{ rightMeta }}</span>
        <button
          v-if="hasTimestamps"
          class="term-tool-btn"
          :class="{ 'is-active': showTime }"
          title="显示或隐藏时间戳"
          type="button"
          @click="showTime = !showTime"
        >
          <AppIcon
            name="clock"
            :size="11"
          />
          <span>时间</span>
        </button>
        <button
          class="term-tool-btn"
          :disabled="!normalizedLines.length"
          title="复制全部日志"
          type="button"
          @click="onCopyLogs"
        >
          <AppIcon
            :name="copied ? 'check' : 'copy'"
            :size="11"
          />
          <span>{{ copied ? '已复制' : '复制' }}</span>
        </button>
      </div>
    </div>

    <div
      v-if="progressPercent !== undefined"
      class="term-progress-track"
    >
      <div
        class="term-progress-fill"
        :style="{ transform: `scaleX(${Math.max(0.04, Math.min(1, progressPercent / 100))})` }"
      />
      <div
        v-if="progressPercent < 100"
        class="term-progress-sheen"
      />
    </div>

    <div class="term-log-body">
      <div
        ref="scrollEl"
        class="term-log-scroll wb-mono"
        data-testid="confirm-log-scroll"
        :style="scrollMaxStyle"
        @scroll="onScroll"
      >
        <div
          v-if="!normalizedLines.length"
          class="term-log-empty"
        >
          {{ emptyText }}
        </div>
        <div
          v-for="(item, idx) in normalizedLines"
          :key="idx"
          class="term-log-line"
          :class="`is-${item.tone}`"
        >
          <span
            v-if="showTime && item.timeText"
            class="term-line-ts"
          >{{ item.timeText }}</span>
          <span class="term-line-text">{{ item.text }}</span>
        </div>
      </div>

      <Transition name="wb-jump-fade">
        <button
          v-if="showJumpToBottom"
          class="term-jump-bottom-btn"
          type="button"
          @click="jumpToBottom"
        >
          ↓ 回到底部
        </button>
      </Transition>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { copyText } from '../ipc/bridge'
import AppIcon from './AppIcon.vue'

export interface TerminalLogEntry {
  ts?: number
  text: string
  error?: boolean
}

type LogTone = 'success' | 'error' | 'warning' | 'muted' | 'heading' | 'normal'

const STICK_THRESHOLD_PX = 32

const props = withDefaults(
  defineProps<{
    lines: Array<string | TerminalLogEntry>
    autoScroll?: boolean
    maxHeight?: number
    showToolbar?: boolean
    showCount?: boolean
    rightMeta?: string
    progressPercent?: number
    hint?: string
    emptyText?: string
  }>(),
  {
    autoScroll: false,
    maxHeight: 220,
    showToolbar: true,
    showCount: true,
    rightMeta: '',
    progressPercent: undefined,
    hint: '',
    emptyText: '暂无日志输出',
  },
)

const scrollEl = ref<HTMLDivElement | null>(null)
const showTime = ref(false)
const copied = ref(false)
const isSticky = ref(true)
let copyTimer: ReturnType<typeof setTimeout> | null = null

function formatTs(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return ''
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

function classifyLine(text: string, isError?: boolean): LogTone {
  const s = text.trim()
  if (s.startsWith('===')) return 'heading'
  if (s.startsWith('✓') || s.startsWith('成功合并的分支') || s.startsWith('全部已合并')) {
    return 'success'
  }
  if (s.startsWith('✗ 检测到冲突') || s.startsWith('存在冲突')) {
    return 'warning'
  }
  if (
    isError ||
    s.startsWith('[错误]') ||
    s.startsWith('✗') ||
    s.includes('失败')
  ) {
    return 'error'
  }
  if (
    s.startsWith('[PR #') ||
    s.startsWith('无变更') ||
    s.startsWith('无需合并') ||
    s.startsWith('已停止')
  ) {
    return 'muted'
  }
  return 'normal'
}

const normalizedLines = computed(() =>
  props.lines.map((entry) => {
    if (typeof entry === 'string') {
      return {
        text: entry,
        timeText: '',
        tone: classifyLine(entry, false),
      }
    }
    return {
      text: entry.text,
      timeText: formatTs(entry.ts),
      tone: classifyLine(entry.text, entry.error),
    }
  }),
)

const hasTimestamps = computed(() =>
  normalizedLines.value.some((l) => Boolean(l.timeText)),
)

const showJumpToBottom = computed(
  () => props.autoScroll && !isSticky.value && normalizedLines.value.length > 0,
)

const scrollMaxStyle = computed(() => ({
  maxHeight: `${props.maxHeight}px`,
}))

function onScroll() {
  const el = scrollEl.value
  if (!el) return
  // clientHeight 为 0 时（如 jsdom 单测）视作贴底，避免误阻断自动滚底
  if (el.clientHeight === 0) {
    isSticky.value = true
    return
  }
  const distance = el.scrollHeight - el.scrollTop - el.clientHeight
  isSticky.value = distance <= STICK_THRESHOLD_PX
}

async function scrollToBottom() {
  await nextTick()
  const el = scrollEl.value
  if (!el) return
  el.scrollTop = el.scrollHeight
  isSticky.value = true
}

function jumpToBottom() {
  void scrollToBottom()
}

watch(
  () => props.lines.length,
  () => {
    if (props.autoScroll && isSticky.value) void scrollToBottom()
  },
)

async function onCopyLogs() {
  if (!normalizedLines.value.length) return
  const payload = normalizedLines.value
    .map((l) => (showTime.value && l.timeText ? `[${l.timeText}] ${l.text}` : l.text))
    .join('\n')
  try {
    await copyText(payload)
    copied.value = true
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copied.value = false
      copyTimer = null
    }, 1800)
  } catch {
    copied.value = false
  }
}

onUnmounted(() => {
  if (copyTimer) {
    clearTimeout(copyTimer)
    copyTimer = null
  }
})
</script>

<style scoped>
.term-log-shell {
  display: flex;
  flex-direction: column;
  width: 100%;
}

.term-log-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  background-color: var(--wb-bg-elevated);
  border-bottom: 1px solid var(--wb-divider);
}

.term-log-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 11px;
  color: var(--wb-text-3);
}

.term-log-hint {
  color: var(--wb-text-3);
}

.term-log-count {
  color: var(--wb-text-3);
}

.term-log-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 0 0 auto;
}

.term-right-meta {
  font-size: 11px;
  color: var(--wb-text-3);
  margin-right: 2px;
  white-space: nowrap;
}

.term-progress-track {
  position: relative;
  height: 2.5px;
  width: 100%;
  background-color: var(--wb-divider);
  overflow: hidden;
}

.term-progress-fill {
  height: 100%;
  width: 100%;
  transform-origin: left center;
  background: linear-gradient(90deg, var(--wb-accent-strong), var(--wb-accent));
  transition: transform 240ms var(--wb-ease-out);
}

.term-progress-sheen {
  position: absolute;
  inset: 0;
  width: 32%;
  background: linear-gradient(
    90deg,
    transparent,
    rgba(255, 255, 255, 0.45),
    transparent
  );
  animation: wb-term-sheen 1.6s linear infinite;
  pointer-events: none;
}

@keyframes wb-term-sheen {
  0% {
    transform: translateX(-120%);
  }
  100% {
    transform: translateX(420%);
  }
}

.term-tool-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 7px;
  border-radius: 5px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--wb-text-3);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
  transition:
    background-color var(--wb-transition),
    border-color var(--wb-transition),
    color var(--wb-transition),
    transform 120ms var(--wb-ease-out);
}

.term-tool-btn:hover:not(:disabled) {
  background-color: var(--wb-row-hover);
  color: var(--wb-text-1);
}

.term-tool-btn:active:not(:disabled) {
  transform: scale(0.96);
}

.term-tool-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.term-tool-btn.is-active {
  border-color: var(--wb-accent-border);
  background-color: var(--wb-accent-soft);
  color: var(--wb-accent-text);
}

.term-log-body {
  position: relative;
}

.term-log-scroll {
  overflow-y: auto;
  overflow-x: auto;
  padding: 8px 10px;
  font-size: 12px;
  line-height: 1.55;
  color: var(--wb-text-2);
}

.term-log-empty {
  color: var(--wb-text-3);
  font-size: 12px;
  padding: 8px 2px;
}

.term-log-line {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  padding: 0.5px 0;
}

.term-line-ts {
  flex: 0 0 auto;
  color: var(--wb-text-3);
  opacity: 0.72;
  user-select: none;
}

.term-line-text {
  min-width: 0;
  flex: 1 1 auto;
}

.term-log-line.is-heading {
  color: var(--wb-accent-text);
  font-weight: 600;
}

.term-log-line.is-success {
  color: var(--wb-success);
}

.term-log-line.is-warning {
  color: var(--wb-warning);
}

.term-log-line.is-error {
  color: var(--wb-danger);
}

.term-log-line.is-muted {
  color: var(--wb-text-3);
}

.term-log-line.is-normal {
  color: var(--wb-text-2);
}

.term-jump-bottom-btn {
  position: absolute;
  right: 12px;
  bottom: 10px;
  height: 24px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid var(--wb-accent-border);
  background-color: var(--wb-bg-elevated);
  color: var(--wb-accent-text);
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.24);
  cursor: pointer;
  transition:
    background-color var(--wb-transition),
    transform 120ms var(--wb-ease-out);
}

.term-jump-bottom-btn:hover {
  background-color: var(--wb-accent-soft);
}

.term-jump-bottom-btn:active {
  transform: scale(0.95);
}

.wb-jump-fade-enter-active,
.wb-jump-fade-leave-active {
  transition:
    opacity 150ms var(--wb-ease-out),
    transform 150ms var(--wb-ease-out);
}

.wb-jump-fade-enter-from,
.wb-jump-fade-leave-to {
  opacity: 0;
  transform: translateY(4px);
}

@media (prefers-reduced-motion: reduce) {
  .term-progress-sheen {
    animation: none !important;
  }
}
</style>
