import type { MergeResult } from '../../main/services/mergeTypes'

export type CnbUser = {
  id?: string
  username?: string
  nickname?: string
  name?: string
  [key: string]: unknown
}

export type CnbRepo = {
  id?: string
  name?: string
  /** 完整仓库路径，格式：组织名称/仓库名称 */
  path?: string
  web_url?: string
  description?: string
  /** 是否被当前访问者（令牌所属用户）在 CNB 服务端置顶 */
  pinned?: boolean
  /** 服务端置顶时间 */
  pinned_time?: string
  [key: string]: unknown
}

export type CnbBranch = {
  name?: string
  protected?: boolean
  locked?: boolean
  commit?: { sha?: string }
  [key: string]: unknown
}

/**
 * CNB 合并请求（Pull Request）
 * - mergeable_state: checking | mergeable | merging | merged | conflict | no-merge-base
 * - state: open | closed | merged
 * - blocked_on: no_merge_base | internal_error | code_conflict | status_check | waiting_review
 */
export type CnbPull = {
  number?: string | number
  title?: string
  state?: 'open' | 'closed' | 'merged' | string
  mergeable_state?:
    | 'checking'
    | 'mergeable'
    | 'merging'
    | 'merged'
    | 'conflict'
    | 'no-merge-base'
    | string
  blocked_on?: string
  is_merged?: boolean
  head?: { ref?: string; sha?: string }
  base?: { ref?: string; sha?: string }
  author?: { username?: string; nickname?: string }
  [key: string]: unknown
}

export type CnbApiError = {
  status: number
  message: string
  data?: unknown
}

export type CreatePullResult =
  | { status: 'noop'; message: string }
  | { status: 'error'; message: string; code?: number }
  | CnbPull

export type WatchMergeStyle = 'merge' | 'squash' | 'rebase'

export type GitWatchRuleStatus = 'running' | 'success' | 'conflict' | 'failure' | 'noop'

export type GitWatchRule = {
  /** 唯一规则 ID */
  id: string
  /** 本地 Git 仓库绝对路径 */
  localPath: string
  /** 对应的 CNB 仓库完整路径，例如 org/repo */
  repo: string
  /** 展示名（默认取仓库名或目录名） */
  name: string
  /** 可选分组名，留空表示单项目未分组 */
  group: string
  /** 是否启用自动监听 */
  enabled: boolean
  /** 监听的 Git remote 名称，默认 origin */
  remoteName: string
  /** Push 后自动合并到的目标分支列表（可多选，默认 dev / test） */
  targets: string[]
  /** 可选源分支前缀过滤（留空则除 main/master 及目标分支外全触发） */
  sourceBranchPrefixes?: string[]
  /** 自动合并方式 */
  mergeStyle: WatchMergeStyle
  /** 合并成功时是否也弹系统通知（默认 false，失败/冲突始终通知） */
  notifyOnSuccess?: boolean
  /** 最近一次触发时间戳（毫秒） */
  lastTriggeredAt?: number
  /** 最近一次触发的源分支 */
  lastSourceBranch?: string
  /** 最近一次触发结果状态 */
  lastStatus?: GitWatchRuleStatus
  /** 最近一次触发的简短摘要 */
  lastSummaryText?: string
}

export type GitWatchRuleInput = Omit<
  GitWatchRule,
  'id' | 'lastTriggeredAt' | 'lastSourceBranch' | 'lastStatus' | 'lastSummaryText'
> & {
  id?: string
}

export type InspectLocalGitRemote = {
  name: string
  url: string
  repo: string
}

export type InspectLocalGitResult = {
  ok: boolean
  localPath: string
  name?: string
  repo?: string
  remoteName?: string
  remoteUrl?: string
  currentBranch?: string
  remotes?: InspectLocalGitRemote[]
  error?: string
}

export type AutoMergeEventPayload = {
  runId: string
  ruleId: string
  ruleName: string
  group: string
  repo: string
  sourceBranch: string
  targets: string[]
  sha: string
  phase: 'started' | 'finished'
  timestamp: number
  summary?: MergeResult
  logLines?: string[]
  error?: string
}
