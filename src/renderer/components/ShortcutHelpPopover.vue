<template>
  <n-popover
    placement="bottom-end"
    :show="show"
    trigger="click"
    @update:show="emit('update:show', $event)"
  >
    <template #trigger>
      <button
        aria-label="快捷键速查"
        class="header-icon-btn"
        :title="`快捷键速查 (${modSymbol}/)`"
        type="button"
      >
        <AppIcon
          name="keyboard"
          :size="15"
        />
      </button>
    </template>
    <div class="shortcut-popover">
      <div class="shortcut-head">
        <span class="shortcut-title">快捷键速查</span>
        <kbd class="shortcut-kbd wb-mono">{{ modSymbol }}/</kbd>
      </div>
      <div class="shortcut-list">
        <div
          v-for="item in shortcuts"
          :key="item.keys"
          class="shortcut-row"
        >
          <span class="shortcut-desc">{{ item.desc }}</span>
          <kbd class="shortcut-kbd wb-mono">{{ item.keys }}</kbd>
        </div>
      </div>
    </div>
  </n-popover>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { NPopover } from '../ui/naive'
import AppIcon from './AppIcon.vue'

const props = withDefaults(
  defineProps<{
    show: boolean
    isWindows?: boolean
  }>(),
  {
    isWindows: false,
  },
)

const emit = defineEmits<{
  (e: 'update:show', val: boolean): void
}>()

const modSymbol = computed(() => (props.isWindows ? 'Ctrl+' : '⌘'))

const shortcuts = computed(() => {
  const m = modSymbol.value
  return [
    { keys: `${m}F`, desc: '聚焦当前列搜索框' },
    { keys: `${m}1 / 2 / 3`, desc: '直达仓库 / 源 / 目标搜索' },
    { keys: '↑ ↓ / Enter', desc: '列表移动与选中（目标可勾）' },
    { keys: 'Space', desc: '勾选或取消目标分支' },
    { keys: 'Shift + 点击', desc: '区间连续多选目标分支' },
    { keys: `${m}A`, desc: '全选当前目标分支' },
    { keys: 'P', desc: '仓库列置顶/取消置顶高亮项' },
    { keys: `${m}Enter`, desc: '拉起确认并再次按下直接提交' },
    { keys: `${m}+ / - / 0`, desc: '界面安全缩放与重置' },
    { keys: 'Esc', desc: '清空搜索词并退出焦点' },
  ]
})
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

.shortcut-popover {
  width: 300px;
}

.shortcut-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 8px;
  margin-bottom: 6px;
  border-bottom: 1px solid var(--wb-divider);
}

.shortcut-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--wb-text-1);
}

.shortcut-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.shortcut-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 12px;
}

.shortcut-desc {
  color: var(--wb-text-2);
}

.shortcut-kbd {
  flex: 0 0 auto;
  padding: 1px 6px;
  border-radius: 4px;
  border: 1px solid var(--wb-border);
  background-color: var(--wb-bg-sunken);
  color: var(--wb-text-1);
  font-size: 10.5px;
  line-height: 1.4;
}
</style>
