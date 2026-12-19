import type { AdminLocale } from './i18n'

const STATUS_ZH: Readonly<Record<string, string>> = {
  paid: '已支付',
  open: '待支付',
  failed: '失败',
  refunded: '已退款',
  pending: '待处理',
  succeeded: '已成功',
  active: '生效中',
  inactive: '已停用',
  canceling: '到期取消',
  past_due: '扣款逾期',
  paused: '已暂停',
  ended: '已结束',
  draft: '草稿',
  published: '已发布',
  archived: '已归档',
  dynamic: '动态文章',
  static: '静态文章',
  available: '可用',
  redeemed: '已核销',
  disabled: '已停用',
  revoked: '已撤销',
  applied: '已生效',
  approved: '已批准',
  rejected: '已拒绝',
  executed: '已执行',
  completed: '已完成',
  awaiting_approval: '等待审批',
  queued: '排队中',
  processing: '处理中',
  canceled: '已取消',
  needs_review: '待复核',
  expired: '已过期',
  unknown: '结果未知',
  exception: '异常复核',
  refund: '退款复核',
  review: '待复核',
  grant: '发放',
  hold: '冻结',
  spend: '消耗',
  release: '解冻',
  reclaim: '回收',
  admin_adjust: '手工调整',
  personal: '个人空间',
  team: '团队空间',
  owner: '所有者',
  member: '成员',
  normal: '普通',
  low: '低',
  medium: '中',
  high: '高',
  urgent: '紧急',
  user: '用户',
  admin: '管理员',
  system: '系统',
  banned: '已封禁',
  deleted: '已注销',
  verified: '已验证',
  live: '正式环境',
  test: '测试环境',
  b2b: '企业',
  pack: '积分包',
  subscription: '订阅',
  credits: '积分包',
  feature: '功能权益',
  Settled: '已结算',
  settled: '已结算',
  refunded_short: '已退',
  Review: '复核中',
  review_status: '复核中',
  pending_renewal_confirmation: '续费待确认（系统托管）',
  refund_spent_credits: '退款积分缺口',
  partial_refund_reclaim: '部分积分未回收',
  webhook_amount_mismatch: '回调金额不一致',
  subscription_period_conflict: '订阅周期冲突',
}

const TIMELINE_KIND_ZH: Readonly<Record<string, string>> = {
  user_signup: '用户注册',
  user_registered: '用户注册',
  order_created: '创建订单',
  order_paid: '支付成功',
  order_failed: '订单失败',
  subscription_started: '订阅开通',
  subscription_updated: '订阅变更',
  redeem_applied: '兑换码核销',
  redeem_revoked: '兑换撤销',
  credits_granted: '积分发放',
  credit_adjust: '积分调账',
  credits_adjusted: '积分调整',
  credits_spent: '积分消耗',
  media_job: '媒体任务',
  media_job_created: '任务创建',
  media_job_succeeded: '任务完成',
  media_job_failed: '任务失败',
  order_refunded: '订单退款',
  credits_reclaimed: '积分回收',
  support_ticket: '客服工单',
  ticket_created: '工单创建',
  ticket_replied: '工单回复',
  waitlist_joined: '加入候补',
  user_event: '用户行为',
  admin_audit: '管理操作',
  signup_bonus_granted: '新人礼遇发放',
  signup_bonus_not_granted: '新人礼遇未发放',
  view_as_started: '开启只读排障',
  view_as_ended: '结束只读排障',
  view_as_write_blocked: '排障写操作拦截',
  dispute_opened: '拒付争议开启',
  dispute_won: '拒付申诉胜诉',
  dispute_lost: '拒付败诉回收',
}

const ROLE_CODE_ZH: Readonly<Record<string, string>> = {
  super_admin: '超级管理员',
  admin: '管理员',
  support: '客服专员',
  viewer: '只读观察员',
}


export function translateStatus(value: string | null | undefined, locale: AdminLocale): string {
  if (!value) return '—'
  if (locale === 'en') return value
  const exact = STATUS_ZH[value] ?? STATUS_ZH[value.toLowerCase()]
  if (exact) return exact
  return value
}

export function translateTimelineKind(kind: string, locale: AdminLocale): string {
  if (locale === 'en') return kind.replaceAll('_', ' ')
  return TIMELINE_KIND_ZH[kind] ?? kind.replaceAll('_', ' ')
}

export function translateRoleCode(code: string, locale: AdminLocale): string {
  if (locale === 'en') return code
  return ROLE_CODE_ZH[code] ?? code
}

/** Localizes backend-generated human titles conservatively when a known structured pattern matches. */
export function translateTimelineTitle(title: string, _kind: string, locale: AdminLocale): string {
  if (locale === 'en') return title
  if (title.startsWith('Order ')) return `订单 ${title.slice('Order '.length)}`
  if (title.startsWith('Credits adjusted')) {
    return title.replace('Credits adjusted', '积分调账')
  }
  return title
}
