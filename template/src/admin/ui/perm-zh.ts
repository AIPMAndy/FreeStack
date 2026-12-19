/** Bilingual display labels for the 36 built-in RBAC permissions and permission resource groups. */

export const PERM_ZH_TITLES: Readonly<Record<string, string>> = {
  "*": "全部权限通配（超级管理员）",
  "admin.access": "访问管理后台",
  "admin.analytics.read": "查看行为分析与转化漏斗",
  "admin.users.read": "查看用户档案与动态",
  "admin.users.ban": "封禁与解封用户",
  "admin.passwords.reset": "重置用户登录密码",
  "admin.credits.read": "查看积分账本流水",
  "admin.credits.adjust": "调整账户积分余额",
  "admin.plans.grant": "直接发放套餐权益",
  "admin.rbac.read": "查看角色与权限码",
  "admin.rbac.write": "管理角色与权限分配",
  "admin.orders.read": "查看订单明细",
  "admin.orders.refund": "发起上游渠道全额退款",
  "admin.subscriptions.read": "查看订阅周期记录",
  "admin.reviews.read": "查看账单异常复核",
  "admin.reviews.resolve": "裁决处理账单复核项",
  "admin.redeem.read": "查看兑换码批次与记录",
  "admin.redeem.write": "生成与启停兑换码批次",
  "admin.redeem.revoke": "撤销已核销的兑换记录",
  "admin.redeem.export": "导出明文兑换码 CSV（敏感）",
  "admin.users.view_as": "只读排障视角 View-As（仅限人类）",
  "admin.blog.read": "查看博客文章与分类",
  "admin.blog.write": "管理博客文章与分类",
  "admin.waitlist.read": "查看候补名单线索",
  "admin.waitlist.export": "导出候补名单 CSV",
  "admin.tickets.read": "查看客服工单内容",
  "admin.tickets.write": "修改工单状态与优先级",
  "admin.tickets.reply": "回复客户工单",
  "admin.media.read": "查看 AI 与媒体任务",
  "admin.media.write": "重试与取消媒体任务",
  "admin.settings.read": "查看运行时配置项",
  "admin.settings.write": "修改运行时配置项",
  "admin.settings.test": "运行配置连通性测试",
  "admin.notify.test": "发送运营机器人测试消息",
  "admin.system.read": "检查模板版本更新",
  "admin.audit.read": "查看不可篡改审计日志",
  "admin.agents.manage": "管理 Admin Agent 与密钥",
  "admin.approvals.decide": "审批高危 Agent 操作提案",
}

export const PERM_RESOURCE_ZH: Readonly<Record<string, string>> = {
  "admin": "后台访问",
  "agents": "Agent 管理",
  "analytics": "行为分析",
  "approvals": "高危审批",
  "audit": "审计日志",
  "blog": "博客内容",
  "credits": "积分账本",
  "media": "媒体任务",
  "notify": "运营通知",
  "orders": "订单退款",
  "passwords": "密码安全",
  "plans": "套餐发放",
  "rbac": "角色权限",
  "redeem": "兑换码",
  "reviews": "异常复核",
  "settings": "动态配置",
  "subscriptions": "订阅周期",
  "system": "系统维护",
  "tickets": "客服工单",
  "users": "用户管理",
  "waitlist": "候补线索"
} as const

export function permTitle(title: string, code: string, locale: "en" | "zh"): string {
  return locale === "zh" ? (PERM_ZH_TITLES[code] ?? title) : title
}

export function permResourceLabel(resource: string, locale: "en" | "zh"): string {
  return locale === "zh" ? (PERM_RESOURCE_ZH[resource.toLowerCase()] ?? resource) : resource
}
