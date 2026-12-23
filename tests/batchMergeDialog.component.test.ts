import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import BatchMergeConfirmDialog from '../src/renderer/components/BatchMergeConfirmDialog.vue'

describe('BatchMergeConfirmDialog', () => {
  const originalIpc = (globalThis as any).window?.ipcRenderer

  beforeEach(() => {
    (globalThis as any).window.ipcRenderer = {
      on: vi.fn(),
      off: vi.fn(),
      invoke: vi.fn(),
    }
  })

  afterEach(() => {
    (globalThis as any).window.ipcRenderer = originalIpc
  })

  it('点击确认会触发 run 并发出 run-finish', async () => {
    const run = vi.fn().mockResolvedValue({
      ok: true,
      merged: [{ source: 'feat', target: 'main' }],
      conflicts: [],
      noop: [],
      failures: [],
    })

    const wrapper = mount(BatchMergeConfirmDialog, {
      attachTo: document.body,
      props: {
        show: true,
        repo: 'org/repo',
        sourceBranches: ['feat'],
        targetCount: 2,
        logLines: [],
        run,
      },
    })

    await nextTick()

    const confirmBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => (b.textContent || '').trim().startsWith('确认'),
    )
    expect(confirmBtn).toBeTruthy()
    ;(confirmBtn as HTMLButtonElement).click()

    for (let i = 0; i < 8; i++) {
      await nextTick()
      await Promise.resolve()
    }

    expect(run).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledWith('org/repo', ['feat'])
    expect(wrapper.emitted('run-finish')).toBeTruthy()
    expect(wrapper.emitted('run-finish')![0]?.[0]).toEqual({
      ok: true,
      merged: [{ source: 'feat', target: 'main' }],
      conflicts: [],
      noop: [],
      failures: [],
    })

    wrapper.unmount()
  })

  it('repo 为空时点击确认不会触发 run', async () => {
    const run = vi.fn().mockResolvedValue(null)

    const wrapper = mount(BatchMergeConfirmDialog, {
      attachTo: document.body,
      props: {
        show: true,
        repo: '',
        sourceBranches: ['feat'],
        targetCount: 1,
        logLines: [],
        run,
      },
    })

    await nextTick()

    const confirmBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => (b.textContent || '').trim().startsWith('确认'),
    )
    expect(confirmBtn).toBeTruthy()
    ;(confirmBtn as HTMLButtonElement).click()

    for (let i = 0; i < 4; i++) {
      await nextTick()
      await Promise.resolve()
    }

    expect(run).not.toHaveBeenCalled()
    expect(wrapper.emitted('run-finish')).toBeFalsy()

    wrapper.unmount()
  })
})

describe('BatchMergeConfirmDialog 目标标签可移除与合并历史', () => {
  const originalIpc2 = (globalThis as any).window?.ipcRenderer

  beforeEach(() => {
    (globalThis as any).window.ipcRenderer = {
      on: vi.fn(),
      off: vi.fn(),
      invoke: vi.fn(),
    }
  })

  afterEach(() => {
    (globalThis as any).window.ipcRenderer = originalIpc2
  })

  it("点击目标标签的关闭按钮 emit remove-target", async () => {
    const run = vi.fn()
    const wrapper = mount(BatchMergeConfirmDialog, {
      attachTo: document.body,
      props: {
        show: true,
        repo: 'org/repo',
        sourceBranches: ['feat'],
        targetCount: 2,
        targetBranches: ['dev', 'test'],
        logLines: [],
        run,
      },
    })
    await nextTick()

    const closeBtns = document.body.querySelectorAll(
      '.n-tag .n-base-close',
    )
    expect(closeBtns.length).toBe(2)
    ;(closeBtns[0] as HTMLElement).click()
    await nextTick()

    expect(wrapper.emitted('remove-target')).toBeTruthy()
    expect(wrapper.emitted('remove-target')![0][0]).toBe('dev')
    wrapper.unmount()
  })

  it('展示当前仓库的上次合并记录与最近历史', async () => {
    const now = Date.now()
    const run = vi.fn()
    const wrapper = mount(BatchMergeConfirmDialog, {
      attachTo: document.body,
      props: {
        show: true,
        repo: 'org/repo',
        sourceBranches: ['feat'],
        targetCount: 1,
        targetBranches: ['dev'],
        logLines: [],
        run,
        history: [
          { ts: now - 3_600_000, repo: 'org/repo', source: 'feat', targets: ['dev', 'test'], ok: true, merged: 2, conflicts: 0, failures: 0, noop: 0 },
          { ts: now - 86_400_000, repo: 'org/repo', source: 'fix', targets: ['dev'], ok: false, merged: 0, conflicts: 1, failures: 0, noop: 0 },
          { ts: now - 7_200_000, repo: 'org/other', source: 'x', targets: ['y'], ok: true, merged: 1, conflicts: 0, failures: 0, noop: 0 },
        ],
      },
    })
    await nextTick()

    const text = document.body.textContent || ''
    expect(text).toContain('上次合并：1 小时前 · feat → dev、test · 成功 2 / 冲突 0 / 失败 0')
    expect(text).toContain('该仓库最近 2 次合并')
    expect(text).toContain('1 天前 · fix → dev（成功 0 / 冲突 1 / 失败 0）')
    // 其他仓库的记录不展示
    expect(text).not.toContain('org/other')
    wrapper.unmount()
  })

  it('无历史记录时不显示上次合并文案', async () => {
    const run = vi.fn()
    const wrapper = mount(BatchMergeConfirmDialog, {
      attachTo: document.body,
      props: {
        show: true,
        repo: 'org/repo',
        sourceBranches: ['feat'],
        targetCount: 1,
        targetBranches: ['dev'],
        logLines: [],
        run,
        history: [],
      },
    })
    await nextTick()

    const text = document.body.textContent || ''
    expect(text).not.toContain('上次合并')
    expect(text).not.toContain('次合并')
    wrapper.unmount()
  })

  it('打开确认弹窗时并发预检领先提交数并支持浏览器打开 Diff 链接', async () => {
    const invokeMock = vi.fn(async (channel: string) => {
      if (channel === 'cnb:compare-branches') {
        return {
          dev: { totalCommits: 3 },
          gray: { totalCommits: 0 },
        }
      }
      return undefined
    })
    ;(globalThis as any).window.ipcRenderer = {
      on: vi.fn(),
      off: vi.fn(),
      invoke: invokeMock,
    }

    const run = vi.fn()
    const wrapper = mount(BatchMergeConfirmDialog, {
      attachTo: document.body,
      props: {
        show: true,
        repo: 'org/repo',
        sourceBranches: ['feat/pay'],
        targetCount: 2,
        targetBranches: ['dev', 'gray'],
        logLines: [],
        run,
      },
    })

    for (let i = 0; i < 6; i++) {
      await nextTick()
      await Promise.resolve()
    }

    const text = document.body.textContent || ''
    expect(text).toContain('+3')
    expect(text).toContain('无变更')

    const diffBtn = document.body.querySelector(
      '[aria-label="查看 feat/pay 到 dev 的代码差异"]',
    ) as HTMLElement | null
    expect(diffBtn).toBeTruthy()
    diffBtn!.click()
    await Promise.resolve()

    expect(invokeMock).toHaveBeenCalledWith(
      'shell:open-external',
      'https://cnb.cool/org/repo/-/compare/dev...feat%2Fpay',
    )
    wrapper.unmount()
  })

  it('支持切换合并方式并在运行中点击停止后续分支 emit cancel-run', async () => {
    let resolveRun!: (v: any) => void
    const run = vi.fn(
      () =>
        new Promise((r) => {
          resolveRun = r
        }),
    )

    const wrapper = mount(BatchMergeConfirmDialog, {
      attachTo: document.body,
      props: {
        show: true,
        repo: 'org/repo',
        sourceBranches: ['feat'],
        targetCount: 2,
        targetBranches: ['dev', 'test'],
        logLines: [],
        run,
        mergeStyle: 'merge',
      },
    })
    await nextTick()

    const squashInput = document.body.querySelector(
      'input[type="radio"][value="squash"]',
    ) as HTMLInputElement | null
    expect(squashInput).toBeTruthy()
    squashInput!.click()
    await nextTick()
    expect(wrapper.emitted('update:mergeStyle')?.[0]?.[0]).toBe('squash')

    const confirmBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => (b.textContent || '').trim().startsWith('确认'),
    )
    ;(confirmBtn as HTMLButtonElement).click()
    await nextTick()
    await nextTick()

    const stopBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => (b.textContent || '').trim() === '停止后续分支',
    )
    expect(stopBtn).toBeTruthy()
    ;(stopBtn as HTMLButtonElement).click()
    await nextTick()

    expect(wrapper.emitted('cancel-run')).toBeTruthy()

    resolveRun({
      ok: true,
      merged: [],
      conflicts: [],
      noop: [],
      failures: [],
      cancelled: true,
    })
    await nextTick()
    wrapper.unmount()
  })

  it("删光全部目标分支后确认按钮禁用且 Ctrl/Cmd+Enter 不触发 run", async () => {
    const run = vi.fn().mockResolvedValue(null)
    const wrapper = mount(BatchMergeConfirmDialog, {
      attachTo: document.body,
      props: {
        show: true,
        repo: 'org/repo',
        sourceBranches: ['feat'],
        targetCount: 1,
        targetBranches: ['dev'],
        logLines: [],
        run,
      },
    })
    await nextTick()

    await wrapper.setProps({ targetBranches: [], targetCount: 0 })
    await nextTick()

    const confirmBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => (b.textContent || '').trim().startsWith('确认'),
    ) as HTMLButtonElement | undefined
    expect(confirmBtn).toBeTruthy()
    expect(confirmBtn!.disabled).toBe(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true }))
    await nextTick()
    expect(run).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it("合并中终端顶栏融合无重复 lines 计数、含复制按钮且用户上滚出现回到底部按钮", async () => {
    let resolveRun!: (v: any) => void
    const run = vi.fn(
      () =>
        new Promise((r) => {
          resolveRun = r
        }),
    )

    const wrapper = mount(BatchMergeConfirmDialog, {
      attachTo: document.body,
      props: {
        show: true,
        repo: 'org/repo',
        sourceBranches: ['feat'],
        targetCount: 1,
        targetBranches: ['dev'],
        logLines: ['L1', 'L2'],
        run,
      },
    })
    await nextTick()

    const confirmBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => (b.textContent || '').trim().startsWith('确认'),
    )
    ;(confirmBtn as HTMLButtonElement).click()
    await nextTick()
    await nextTick()

    const wrap = document.body.querySelector(
      '[data-testid="confirm-log-wrapper"]',
    ) as HTMLElement | null
    expect(wrap).toBeTruthy()
    // 验证仅出现一次 "2 lines"（无双工具栏重复计数）
    const matches = (wrap!.textContent || '').match(/\b2 lines\b/g) || []
    expect(matches.length).toBe(1)
    expect(wrap!.textContent || '').toContain('复制')

    // 模拟用户主动上滚查看较早日志
    const scroller = wrap!.querySelector(
      '[data-testid="confirm-log-scroll"]',
    ) as HTMLDivElement
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 120 })
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 500 })
    scroller.scrollTop = 100
    scroller.dispatchEvent(new Event('scroll'))
    await nextTick()

    // 上滚后新增日志不强制拉回底部，且出现「回到底部」按钮
    await wrapper.setProps({ logLines: ['L1', 'L2', 'L3'] })
    await nextTick()
    expect(scroller.scrollTop).toBe(100)
    const jumpBtn = Array.from(wrap!.querySelectorAll('button')).find((b) =>
      (b.textContent || '').includes('回到底部'),
    ) as HTMLButtonElement | undefined
    expect(jumpBtn).toBeTruthy()

    // 点击「回到底部」立即滚回底部并收起浮标
    jumpBtn!.click()
    await nextTick()
    await nextTick()
    expect(scroller.scrollTop).toBe(500)

    resolveRun({ ok: true, merged: [], conflicts: [], noop: [], failures: [] })
    await nextTick()
    wrapper.unmount()
  })

  it("confirmRun 结束后在 after-leave 之前保持运行态视图不闪回确认表单", async () => {
    const run = vi.fn().mockResolvedValue({
      ok: true,
      merged: [{ source: 'feat', target: 'dev' }],
      conflicts: [],
      noop: [],
      failures: [],
    })

    const wrapper = mount(BatchMergeConfirmDialog, {
      attachTo: document.body,
      props: {
        show: true,
        repo: 'org/repo',
        sourceBranches: ['feat'],
        targetCount: 1,
        targetBranches: ['dev'],
        logLines: ['✓ 合并成功: feat -> dev'],
        run,
      },
    })
    await nextTick()

    const confirmBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => (b.textContent || '').trim().startsWith('确认'),
    )
    ;(confirmBtn as HTMLButtonElement).click()
    for (let i = 0; i < 6; i++) {
      await nextTick()
      await Promise.resolve()
    }

    // run 已结束并发出 update:show=false，此时模拟尚未触发 after-leave
    expect(wrapper.emitted('update:show')?.[0]?.[0]).toBe(false)
    expect(wrapper.emitted('run-finish')).toBeTruthy()
    await wrapper.setProps({ show: false })
    await nextTick()
    expect((wrapper.vm as any).confirmRunning).toBe(true)

    // 触发 after-leave 后才复位 confirmRunning
    ;(wrapper.vm as any).onAfterLeave()
    await nextTick()
    expect((wrapper.vm as any).confirmRunning).toBe(false)
    expect(wrapper.emitted('after-leave')).toBeTruthy()

    wrapper.unmount()
  })
})
