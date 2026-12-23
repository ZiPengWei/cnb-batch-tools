<template>
  <n-popover
    v-model:show="historyOpen"
    placement="bottom-end"
    trigger="click"
  >
    <template #trigger>
      <button
        aria-label="最近合并历史"
        class="header-icon-btn"
        title="最近合并历史"
        type="button"
      >
        <AppIcon
          name="history"
          :size="15"
        />
        <span
          v-if="history.length"
          aria-hidden="true"
          class="wb-dot-badge is-accent"
        />
      </button>
    </template>
    <div class="history-popover">
      <div class="history-pop-head">
        <span class="history-pop-title">最近合并记录</span>
        <div class="history-pop-head-right">
          <span class="history-pop-badge wb-mono">{{ visibleHistory.length }} 条</span>
          <button
            v-if="history.length"
            class="history-clear-btn"
            type="button"
            @click="emit('clear-history')"
          >
            清空
          </button>
        </div>
      </div>

      <div
        v-if="history.length && selectedRepo"
        class="history-filter-tabs"
      >
        <span
          aria-hidden="true"
          class="history-tab-thumb"
          :class="{ 'is-right': scope === 'current' }"
        />
        <button
          class="history-tab-btn"
          :class="{ active: scope === 'all' }"
          type="button"
          @click="scope = 'all'"
        >
          全部 ({{ history.length }})
        </button>
        <button
          class="history-tab-btn"
          :class="{ active: scope === 'current' }"
          type="button"
          @click="scope = 'current'"
        >
          当前仓库 ({{ currentRepoCount }})
        </button>
      </div>

      <div
        v-if="visibleHistory.length"
        class="history-timeline"
      >
        <button
          v-for="item in visibleHistory"
          :key="`${item.ts}-${item.repo}`"
          class="timeline-item"
          title="点击一键回填此次仓库、源分支与目标分支"
          type="button"
          @click="onSelectHistory(item)"
        >
          <span
            class="timeline-dot"
            :class="item.ok ? 'is-ok' : item.failures ? 'is-err' : 'is-warn'"
          />
          <div class="timeline-content">
            <div class="timeline-top">
              <div class="timeline-repo-wrap">
                <span
                  v-if="item.auto"
                  class="timeline-auto-tag"
                >自动</span>
                <span
                  class="timeline-repo wb-mono wb-ellipsis"
                  :title="item.repo"
                >{{ item.repo }}</span>
              </div>
              <span class="timeline-time">
                {{ formatRelativeTime(item.ts) }}
              </span>
            </div>
            <div class="timeline-branch wb-mono wb-ellipsis">
              {{ item.source }} → {{ item.targets.join('、') }}
            </div>
            <div class="timeline-bottom">
              <div class="timeline-stats wb-mono">
                <span class="t-stat is-ok">成功 {{ item.merged }}</span>
                <span
                  v-if="item.conflicts"
                  class="t-stat is-warn"
                >冲突 {{ item.conflicts }}</span>
                <span
                  v-if="item.failures"
                  class="t-stat is-err"
                >失败 {{ item.failures }}</span>
                <span
                  v-if="item.noop"
                  class="t-stat is-muted"
                >无变更 {{ item.noop }}</span>
              </div>
              <span class="timeline-apply-hint">填入</span>
            </div>
          </div>
        </button>
      </div>
      <div
        v-else
        class="history-empty"
      >
        <AppIcon
          name="history"
          :size="18"
        />
        <span>{{ scope === 'current' && history.length ? '当前仓库暂无合并记录' : '暂无合并记录' }}</span>
      </div>
    </div>
  </n-popover>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { formatRelativeTime, type MergeHistoryEntry } from '../store/merge'
import { NPopover } from '../ui/naive'
import AppIcon from './AppIcon.vue'

const props = withDefaults(
  defineProps<{
    history: MergeHistoryEntry[]
    selectedRepo?: string
  }>(),
  {
    selectedRepo: '',
  },
)

const emit = defineEmits<{
  (e: 'apply-history', item: MergeHistoryEntry): void
  (e: 'clear-history'): void
}>()

const historyOpen = ref(false)
const scope = ref<'all' | 'current'>('all')

const currentRepoCount = computed(() =>
  props.selectedRepo
    ? props.history.filter((h) => h.repo === props.selectedRepo).length
    : 0,
)

const visibleHistory = computed(() => {
  if (scope.value === 'current' && props.selectedRepo) {
    return props.history.filter((h) => h.repo === props.selectedRepo)
  }
  return props.history
})

watch(
  () => props.selectedRepo,
  (repo) => {
    if (!repo) scope.value = 'all'
  },
)

function onSelectHistory(item: MergeHistoryEntry) {
  historyOpen.value = false
  emit('apply-history', item)
}
</script>

<style scoped>
.header-icon-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border-radius: var(--wb-radius-sm);
  border: 1px solid var(--wb-border);
  background-color: transparent;
  color: var(--wb-text-2);
  cursor: pointer;
  transition:
    background-color var(--wb-transition),
    border-color var(--wb-transition),
    color var(--wb-transition),
    transform 140ms var(--wb-ease-out);
}

.header-icon-btn:active {
  transform: scale(0.96);
}

.header-icon-btn:hover {
  background-color: var(--wb-row-hover);
  border-color: var(--wb-border-strong);
  color: var(--wb-text-1);
}

.header-icon-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--wb-accent-ring);
}

.history-popover {
  width: 344px;
}

.history-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 8px;
  margin-bottom: 8px;
  border-bottom: 1px solid var(--wb-divider);
}

.history-pop-head-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.history-clear-btn {
  border: none;
  background: transparent;
  padding: 2px 6px;
  border-radius: 4px;
  color: var(--wb-text-3);
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
  transition:
    color var(--wb-transition),
    background-color var(--wb-transition);
}

.history-clear-btn:hover {
  color: var(--wb-danger);
  background-color: var(--wb-danger-soft);
}

.history-pop-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--wb-text-1);
}

.history-pop-badge {
  font-size: 11px;
  color: var(--wb-text-3);
  padding: 1px 6px;
  border-radius: 999px;
  background-color: var(--wb-bg-subtle);
}

.history-filter-tabs {
  position: relative;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  padding: 2px;
  margin-bottom: 8px;
  border-radius: 7px;
  border: 1px solid var(--wb-border);
  background-color: var(--wb-bg-sunken);
}

.history-tab-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  bottom: 2px;
  width: calc(50% - 2px);
  border-radius: 5px;
  background-color: var(--wb-accent-soft);
  border: 1px solid var(--wb-accent-border);
  transform: translateX(0);
  transition: transform 180ms var(--wb-ease-in-out);
  pointer-events: none;
}

.history-tab-thumb.is-right {
  transform: translateX(100%);
}

.history-tab-btn {
  position: relative;
  z-index: 1;
  height: 24px;
  border: none;
  background: transparent;
  color: var(--wb-text-2);
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
  transition: color 180ms var(--wb-ease-in-out);
}

.history-tab-btn.active {
  color: var(--wb-accent-text);
  font-weight: 600;
}

.history-timeline {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 300px;
  overflow-y: auto;
  padding-right: 2px;
}

.timeline-item {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  width: 100%;
  padding: 7px 9px;
  border-radius: var(--wb-radius-sm);
  border: 1px solid var(--wb-divider);
  background-color: var(--wb-bg-sunken);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    border-color var(--wb-transition),
    background-color var(--wb-transition),
    transform 140ms var(--wb-ease-out);
}

.timeline-item:hover {
  border-color: var(--wb-accent-border);
  background-color: var(--wb-accent-hover);
}

.timeline-item:active {
  transform: scale(0.985);
}

.timeline-bottom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.timeline-apply-hint {
  font-size: 11px;
  font-weight: 500;
  color: var(--wb-accent-text);
  opacity: 0;
  transition: opacity var(--wb-transition);
}

.timeline-item:hover .timeline-apply-hint,
.timeline-item:focus-visible .timeline-apply-hint {
  opacity: 1;
}

.timeline-dot {
  width: 7px;
  height: 7px;
  margin-top: 5px;
  border-radius: 999px;
  flex: 0 0 auto;
}

.timeline-dot.is-ok {
  background-color: var(--wb-success);
}

.timeline-dot.is-warn {
  background-color: var(--wb-warning);
}

.timeline-dot.is-err {
  background-color: var(--wb-danger);
}

.timeline-content {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1 1 auto;
}

.timeline-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.timeline-repo-wrap {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.timeline-auto-tag {
  flex: 0 0 auto;
  padding: 0 5px;
  border-radius: 4px;
  border: 1px solid var(--wb-accent-border);
  background-color: var(--wb-accent-soft);
  color: var(--wb-accent-text);
  font-size: 10px;
  font-weight: 600;
  line-height: 16px;
}

.timeline-repo {
  font-size: 12px;
  font-weight: 600;
  color: var(--wb-text-1);
}

.timeline-time {
  font-size: 11px;
  color: var(--wb-text-3);
  flex: 0 0 auto;
}

.timeline-branch {
  font-size: 11.5px;
  color: var(--wb-text-2);
}

.timeline-stats {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
}

.t-stat.is-ok {
  color: var(--wb-success);
}

.t-stat.is-warn {
  color: var(--wb-warning);
}

.t-stat.is-err {
  color: var(--wb-danger);
}

.t-stat.is-muted {
  color: var(--wb-text-3);
}

.history-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 20px 12px;
  color: var(--wb-text-3);
  font-size: 12px;
}
</style>
