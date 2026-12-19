import { locale, messages } from '../messages.ts'
import type { Database } from '../db.ts'

export type MailTemplateKind = 'login' | 'password_reset' | 'email_verify' | 'team_invite' | 'ticket_reply'
type Locale = ReturnType<typeof locale>

export interface RenderedMail {
  subject: string
  text: string
  html: string
}

export interface MailBrandOptions {
  brandName?: string | null
  brandLogoUrl?: string | null
  supportEmail?: string | null
}

interface TemplateCopy {
  subject: string
  heading: string
  intro: string
  cta: string
  fallback: string
  footer: string
  codeLabel?: string
}


const copyTable: Record<MailTemplateKind, Record<Locale, TemplateCopy>> = {
  login: {
    en: {
      subject: messages.en.emailSubject,
      heading: 'Confirm your sign-in',
      intro: messages.en.emailBody,
      cta: 'Confirm sign-in',
      fallback: 'If the button does not work, copy and open this link:',
      footer: 'Sent by {brand} account security. Never forward sign-in links.',
    },
    zh: {
      subject: messages.zh.emailSubject,
      heading: '确认登录账户',
      intro: messages.zh.emailBody,
      cta: '确认登录',
      fallback: '如果按钮无法点击，请复制以下链接并在浏览器打开：',
      footer: '由 {brand} 账户安全服务发送，请勿向他人转发登录链接。',
    },
    ja: {
      subject: messages.ja.emailSubject,
      heading: 'ログインを確認してください',
      intro: messages.ja.emailBody,
      cta: 'ログインを確認',
      fallback: 'ボタンが開かない場合は、以下のリンクをブラウザに貼り付けてください：',
      footer: '{brand} アカウントセキュリティより送信。リンクは他者に共有しないでください。',
    },
    ko: {
      subject: messages.ko.emailSubject,
      heading: '로그인을 확인해 주세요',
      intro: messages.ko.emailBody,
      cta: '로그인 확인',
      fallback: '버튼이 작동하지 않으면 아래 링크를 복사해 열어 주세요:',
      footer: '{brand} 계정 보안 서비스에서 발송되었습니다. 링크를 공유하지 마세요.',
    },
    de: {
      subject: messages.de.emailSubject,
      heading: 'Anmeldung bestätigen',
      intro: messages.de.emailBody,
      cta: 'Anmeldung bestätigen',
      fallback: 'Falls die Schaltfläche nicht funktioniert, kopiere diesen Link:',
      footer: 'Gesendet vom {brand} Kontoschutz. Teile diesen Link nicht mit anderen.',
    },
    fr: {
      subject: messages.fr.emailSubject,
      heading: 'Confirmez votre connexion',
      intro: messages.fr.emailBody,
      cta: 'Confirmer la connexion',
      fallback: 'Si le bouton ne fonctionne pas, copiez et ouvrez ce lien :',
      footer: 'Envoyé par la sécurité de compte {brand}. Ne transférez jamais ce lien.',
    },
    es: {
      subject: messages.es.emailSubject,
      heading: 'Confirma tu acceso',
      intro: messages.es.emailBody,
      cta: 'Confirmar acceso',
      fallback: 'Si el botón no funciona, copia y abre este enlace:',
      footer: 'Enviado por la seguridad de cuenta de {brand}. No compartas este enlace.',
    },
    pt: {
      subject: messages.pt.emailSubject,
      heading: 'Confirme seu acesso',
      intro: messages.pt.emailBody,
      cta: 'Confirmar acesso',
      fallback: 'Se o botão não funcionar, copie e abra este link:',
      footer: 'Enviado pela segurança de conta {brand}. Nunca encaminhe este link.',
    },
  },
  password_reset: {
    en: {
      subject: 'Reset your password',
      heading: 'Reset your password',
      intro: 'Open this link within 15 minutes to choose a new password. If you did not request a reset, you can safely ignore this email.',
      cta: 'Reset password',
      fallback: 'Or copy and open this link:',
      footer: '{brand} · All previous sessions are signed out after a password reset.',
    },
    zh: {
      subject: '重置你的密码',
      heading: '重置登录密码',
      intro: '请在 15 分钟内打开此链接设置新密码。如非本人操作，请直接忽略此邮件。',
      cta: '重置密码',
      fallback: '或复制以下链接并在浏览器打开：',
      footer: '{brand} · 密码重置成功后，原有全部登录会话将自动失效。',
    },
    ja: {
      subject: 'パスワードを再設定',
      heading: 'パスワードの再設定',
      intro: '15分以内にこのリンクを開いて新しいパスワードを設定してください。心当たりがない場合は無視してください。',
      cta: 'パスワードを再設定',
      fallback: 'または以下のリンクをコピーして開いてください：',
      footer: '{brand} · 再設定後、既存のセッションはすべて終了します。',
    },
    ko: {
      subject: '비밀번호 재설정',
      heading: '비밀번호 재설정',
      intro: '15분 이내에 이 링크를 열어 새 비밀번호를 설정하세요. 본인이 요청하지 않았다면 이 메일을 무시하세요.',
      cta: '비밀번호 재설정',
      fallback: '또는 아래 링크를 복사해 열어 주세요:',
      footer: '{brand} · 비밀번호 재설정 후 기존 세션은 모두 로그아웃됩니다.',
    },
    de: {
      subject: 'Passwort zurücksetzen',
      heading: 'Passwort zurücksetzen',
      intro: 'Öffne diesen Link innerhalb von 15 Minuten, um ein neues Passwort zu wählen. Falls du dies nicht angefordert hast, ignoriere diese E-Mail.',
      cta: 'Passwort zurücksetzen',
      fallback: 'Oder kopiere diesen Link:',
      footer: '{brand} · Nach dem Zurücksetzen werden alle bestehenden Sitzungen beendet.',
    },
    fr: {
      subject: 'Réinitialisez votre mot de passe',
      heading: 'Réinitialisation du mot de passe',
      intro: 'Ouvrez ce lien dans les 15 minutes pour définir un nouveau mot de passe. Si vous n’êtes pas à l’origine de cette demande, ignorez cet e-mail.',
      cta: 'Réinitialiser le mot de passe',
      fallback: 'Ou copiez et ouvrez ce lien :',
      footer: '{brand} · Toutes les sessions existantes seront déconnectées.',
    },
    es: {
      subject: 'Restablece tu contraseña',
      heading: 'Restablecer contraseña',
      intro: 'Abre este enlace en los próximos 15 minutos para elegir una nueva contraseña. Si no lo solicitaste, ignora este correo.',
      cta: 'Restablecer contraseña',
      fallback: 'O copia y abre este enlace:',
      footer: '{brand} · Todas las sesiones anteriores se cerrarán tras el restablecimiento.',
    },
    pt: {
      subject: 'Redefina sua senha',
      heading: 'Redefinir senha',
      intro: 'Abra este link em até 15 minutos para definir uma nova senha. Se você não solicitou, ignore este e-mail.',
      cta: 'Redefinir senha',
      fallback: 'Ou copie e abra este link:',
      footer: '{brand} · Todas as sessões anteriores serão encerradas após a redefinição.',
    },
  },
  email_verify: {
    en: {
      subject: 'Verify your email address',
      heading: 'Verify email ownership',
      intro: 'Confirm this email address within 15 minutes to complete account verification and identity linking.',
      cta: 'Verify email',
      fallback: 'Or copy and open this link:',
      footer: '{brand} · We never merge accounts without verified email ownership.',
    },
    zh: {
      subject: '验证你的电子邮箱',
      heading: '验证邮箱所有权',
      intro: '请在 15 分钟内确认该邮箱地址，以完成账户验证或关联登录方式。',
      cta: '确认验证邮箱',
      fallback: '或复制以下链接并在浏览器打开：',
      footer: '{brand} · 未经验证的邮箱绝不会自动合并账户。',
    },
    ja: {
      subject: 'メールアドレスを確認',
      heading: 'メールアドレスの所有確認',
      intro: '15分以内にこのメールアドレスを確認し、アカウント認証または連携を完了してください。',
      cta: 'メールアドレスを確認',
      fallback: 'または以下のリンクをコピーして開いてください：',
      footer: '{brand} · 未確認のメールでアカウントを自動統合することはありません。',
    },
    ko: {
      subject: '이메일 주소 확인',
      heading: '이메일 소유권 확인',
      intro: '계정 인증 및 로그인 연결을 완료하려면 15분 이내에 이메일 주소를 확인하세요.',
      cta: '이메일 확인',
      fallback: '또는 아래 링크를 복사해 열어 주세요:',
      footer: '{brand} · 확인되지 않은 이메일은 자동으로 병합되지 않습니다.',
    },
    de: {
      subject: 'E-Mail-Adresse bestätigen',
      heading: 'E-Mail-Inhaberschaft bestätigen',
      intro: 'Bestätige diese E-Mail-Adresse innerhalb von 15 Minuten, um die Verifizierung oder Kontoverknüpfung abzuschließen.',
      cta: 'E-Mail bestätigen',
      fallback: 'Oder kopiere diesen Link:',
      footer: '{brand} · Konten werden niemals ohne bestätigte E-Mail automatisch zusammengeführt.',
    },
    fr: {
      subject: 'Vérifiez votre adresse e-mail',
      heading: 'Vérifier la propriété de l’e-mail',
      intro: 'Confirmez cette adresse e-mail dans les 15 minutes pour finaliser la vérification ou l’association du compte.',
      cta: 'Vérifier l’e-mail',
      fallback: 'Ou copiez et ouvrez ce lien :',
      footer: '{brand} · Aucune fusion de compte n’est effectuée sans vérification.',
    },
    es: {
      subject: 'Verifica tu correo electrónico',
      heading: 'Verificar propiedad del correo',
      intro: 'Confirma este correo en los próximos 15 minutos para completar la verificación o vinculación de cuenta.',
      cta: 'Verificar correo',
      fallback: 'O copia y abre este enlace:',
      footer: '{brand} · Nunca combinamos cuentas sin correo verificado.',
    },
    pt: {
      subject: 'Verifique seu endereço de e-mail',
      heading: 'Verificar titularidade do e-mail',
      intro: 'Confirme este e-mail em até 15 minutos para concluir a verificação ou vinculação de conta.',
      cta: 'Verificar e-mail',
      fallback: 'Ou copie e abra este link:',
      footer: '{brand} · Nunca mesclamos contas sem verificação do e-mail.',
    },
  },
  team_invite: {
    en: {
      subject: 'You are invited to join a team',
      heading: 'Team workspace invitation',
      intro: 'You have been invited to join a shared team workspace. Sign in with this email address and accept the invitation within 24 hours.',
      cta: 'Accept invitation',
      fallback: 'Or open the account page and paste the invitation code:',
      codeLabel: 'Invitation code',
      footer: '{brand} · If you do not recognize this team invitation, you can ignore this email.',
    },
    zh: {
      subject: '你收到了一份团队邀请',
      heading: '受邀加入团队空间',
      intro: '你受邀加入一个共享团队工作空间。请在 24 小时内使用本邮箱登录并接受邀请。',
      cta: '接受团队邀请',
      fallback: '也可以打开账户页手动粘贴邀请码：',
      codeLabel: '备用邀请码',
      footer: '{brand} · 若你不认识邀请方，请忽略此邮件。',
    },
    ja: {
      subject: 'チームへの招待が届きました',
      heading: 'チームワークスペースへの招待',
      intro: '共有チームワークスペースに招待されました。24時間以内にこのメールアドレスでログインして招待を承認してください。',
      cta: '招待を承認',
      fallback: 'またはアカウントページで招待コードを入力してください：',
      codeLabel: '招待コード',
      footer: '{brand} · 心当たりがない場合はこのメールを無視してください。',
    },
    ko: {
      subject: '팀 초대가 도착했습니다',
      heading: '팀 워크스페이스 초대',
      intro: '공유 팀 워크스페이스에 초대되었습니다. 24시간 이내에 이 이메일로 로그인하여 초대를 수락하세요.',
      cta: '초대 수락',
      fallback: '또는 계정 페이지에서 초대 코드를 입력할 수 있습니다:',
      codeLabel: '초대 코드',
      footer: '{brand} · 예상치 못한 초대라면 이 메일을 무시하세요.',
    },
    de: {
      subject: 'Einladung zu einem Team-Arbeitsbereich',
      heading: 'Team-Einladung',
      intro: 'Du wurdest zu einem gemeinsamen Team-Arbeitsbereich eingeladen. Melde dich innerhalb von 24 Stunden mit dieser E-Mail an und nimm die Einladung an.',
      cta: 'Einladung annehmen',
      fallback: 'Oder füge diesen Einladungscode auf der Kontoseite ein:',
      codeLabel: 'Einladungscode',
      footer: '{brand} · Falls du diese Einladung nicht erwartest, ignoriere sie einfach.',
    },
    fr: {
      subject: 'Invitation à rejoindre une équipe',
      heading: 'Invitation d’espace d’équipe',
      intro: 'Vous avez été invité à rejoindre un espace d’équipe partagé. Connectez-vous avec cette adresse e-mail et acceptez l’invitation sous 24 heures.',
      cta: 'Accepter l’invitation',
      fallback: 'Ou collez le code d’invitation sur votre page de compte :',
      codeLabel: 'Code d’invitation',
      footer: '{brand} · Si vous ne reconnaissez pas cette invitation, ignorez cet e-mail.',
    },
    es: {
      subject: 'Te invitaron a unirte a un equipo',
      heading: 'Invitación a espacio de equipo',
      intro: 'Has sido invitado a un espacio de equipo compartido. Inicia sesión con este correo y acepta la invitación en las próximas 24 horas.',
      cta: 'Aceptar invitación',
      fallback: 'O pega el código de invitación en tu página de cuenta:',
      codeLabel: 'Código de invitación',
      footer: '{brand} · Si no reconoces esta invitación, ignora este correo.',
    },
    pt: {
      subject: 'Você recebeu um convite para uma equipe',
      heading: 'Convite para espaço de equipe',
      intro: 'Você foi convidado para um espaço de equipe compartilhado. Entre com este e-mail e aceite o convite em até 24 horas.',
      cta: 'Aceitar convite',
      fallback: 'Ou cole o código de convite na sua página de conta:',
      codeLabel: 'Código de convite',
      footer: '{brand} · Se você não reconhece este convite, ignore este e-mail.',
    },
  },
  ticket_reply: {
    en: {
      subject: 'New reply on your support ticket',
      heading: 'Support team replied to your ticket',
      intro: 'Our support team has posted a new response to your inquiry. Open your account to view the full conversation and reply.',
      cta: 'View ticket',
      fallback: 'Or copy and open this link:',
      codeLabel: 'Latest reply',
      footer: '{brand} · Reply directly inside your account workspace for fastest follow-up.',
    },
    zh: {
      subject: '你的客服工单收到了新回复',
      heading: '客服团队已回复你的工单',
      intro: '我们的支持团队已针对你的问题发出新回复。请打开账户中心查看完整对话并继续沟通。',
      cta: '查看工单详情',
      fallback: '或复制以下链接并在浏览器打开：',
      codeLabel: '最新回复内容',
      footer: '{brand} · 如需继续追问，请直接在站内工单页面回复。',
    },
    ja: {
      subject: 'サポートチケットに新しい返信があります',
      heading: 'サポートチームから返信が届きました',
      intro: 'お問い合わせいただいたチケットに新しい返信が投稿されました。アカウント画面で詳細をご確認ください。',
      cta: 'チケットを確認',
      fallback: 'または以下のリンクをコピーして開いてください：',
      codeLabel: '最新の返信',
      footer: '{brand} · 追加のご質問はアカウント内のチケット画面よりご返信ください。',
    },
    ko: {
      subject: '고객 지원 티켓에 새 답변이 도착했습니다',
      heading: '지원 팀이 티켓에 답변했습니다',
      intro: '문의하신 티켓에 새로운 답변이 등록되었습니다. 계정 페이지에서 전체 대화를 확인해 주세요.',
      cta: '티켓 보기',
      fallback: '또는 아래 링크를 복사해 열어 주세요:',
      codeLabel: '최근 답변',
      footer: '{brand} · 추가 문의는 계정 내 티켓 페이지에서 바로 회신해 주세요.',
    },
    de: {
      subject: 'Neue Antwort auf dein Support-Ticket',
      heading: 'Unser Support-Team hat geantwortet',
      intro: 'Zu deiner Anfrage liegt eine neue Antwort vor. Öffne dein Konto, um den gesamten Verlauf einzusehen.',
      cta: 'Ticket öffnen',
      fallback: 'Oder kopiere diesen Link:',
      codeLabel: 'Aktuelle Antwort',
      footer: '{brand} · Antworte für eine schnelle Rückmeldung direkt in deinem Konto.',
    },
    fr: {
      subject: 'Nouvelle réponse à votre ticket de support',
      heading: 'L’équipe support a répondu',
      intro: 'Notre équipe a publié une nouvelle réponse à votre demande. Ouvrez votre compte pour consulter l’échange complet.',
      cta: 'Voir le ticket',
      fallback: 'Ou copiez et ouvrez ce lien :',
      codeLabel: 'Dernière réponse',
      footer: '{brand} · Répondez directement depuis votre espace compte pour un suivi rapide.',
    },
    es: {
      subject: 'Nueva respuesta en tu ticket de soporte',
      heading: 'El equipo de soporte respondió tu ticket',
      intro: 'Nuestro equipo ha publicado una nueva respuesta a tu consulta. Abre tu cuenta para ver la conversación completa.',
      cta: 'Ver ticket',
      fallback: 'O copia y abre este enlace:',
      codeLabel: 'Última respuesta',
      footer: '{brand} · Responde directamente desde tu cuenta para un seguimiento más rápido.',
    },
    pt: {
      subject: 'Nova resposta no seu ticket de suporte',
      heading: 'A equipe de suporte respondeu',
      intro: 'Nossa equipe publicou uma nova resposta para sua solicitação. Abra sua conta para ver a conversa completa.',
      cta: 'Ver ticket',
      fallback: 'Ou copie e abra este link:',
      codeLabel: 'Última resposta',
      footer: '{brand} · Responda diretamente na sua conta para agilizar o atendimento.',
    },
  },
}

export function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/**
 * Only allows HTTPS raster image logos in transactional emails.
 * Automatically rejects SVG (poor email client support & XSS vector), HTTP, and credentialed URLs.
 */
export function safeMailLogoUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.length > 2048) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null
    if (/\.svg(?:$|\?|#)/i.test(parsed.pathname)) return null
    return parsed.href
  } catch {
    return null
  }
}

function safeActionUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl)
  const local = parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname)
  if (parsed.protocol !== 'https:' && !local) {
    throw new Error('unsafe_mail_url')
  }
  return parsed.href
}

function fallbackBrandFromActionUrl(actionUrl: string): string {
  try {
    const host = new URL(actionUrl).hostname.replace(/^www\./i, '')
    return host || 'Account'
  } catch {
    return 'Account'
  }
}

function sanitizeBrandName(raw: unknown, actionUrl: string): string {
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 80)
    if (cleaned) return cleaned
  }
  return fallbackBrandFromActionUrl(actionUrl)
}

function sanitizeSupportEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const cleaned = raw.trim().slice(0, 254)
  return /^[^@\s<>"']+@[^@\s<>"']+\.[^@\s<>"']+$/.test(cleaned) ? cleaned : null
}

/**
 * Resolves white-label brand metadata from D1 `starter_runtime_config` with Worker env fallback.
 * Never throws if D1 or `starter_runtime_config` is absent.
 */
export async function resolveMailBrand(
  env: Record<string, unknown>,
  db?: Database | null,
): Promise<MailBrandOptions> {
  const result: { brandName?: string; brandLogoUrl?: string; supportEmail?: string } = {}
  const d1: Record<string, string> = {}
  if (db) {
    try {
      const res = await db
        .prepare(
          "SELECT key, value FROM starter_runtime_config WHERE key IN ('BRAND_NAME', 'BRAND_LOGO_URL', 'SUPPORT_EMAIL', 'SITE_TITLE') AND encrypted = 0",
        )
        .bind()
        .all<{ key: string; value: string }>()
      for (const row of res.results) {
        const val = typeof row.value === 'string' ? row.value.trim() : ''
        if (val) d1[row.key] = val
      }
    } catch {
      // Gracefully fall back to env vars on pre-0009 schemas.
    }
  }
  if (d1.BRAND_LOGO_URL) result.brandLogoUrl = d1.BRAND_LOGO_URL
  if (d1.SUPPORT_EMAIL) result.supportEmail = d1.SUPPORT_EMAIL
  const envBrand = typeof env.BRAND_NAME === 'string' ? env.BRAND_NAME.trim() : ''
  const envSiteTitle = typeof env.SITE_TITLE === 'string' ? env.SITE_TITLE.trim() : ''
  const chosenBrand = d1.BRAND_NAME || envBrand || d1.SITE_TITLE || envSiteTitle
  if (chosenBrand) result.brandName = chosenBrand
  if (!result.brandLogoUrl && typeof env.BRAND_LOGO_URL === 'string' && env.BRAND_LOGO_URL.trim()) {
    result.brandLogoUrl = env.BRAND_LOGO_URL.trim()
  }
  if (!result.supportEmail && typeof env.SUPPORT_EMAIL === 'string' && env.SUPPORT_EMAIL.trim()) {
    result.supportEmail = env.SUPPORT_EMAIL.trim()
  }
  return result
}

export function renderMailTemplate(
  kind: MailTemplateKind,
  language: unknown,
  params: { actionUrl: string; code?: string; actorLabel?: string } & MailBrandOptions,
): RenderedMail {
  const lang = locale(language)
  const t = copyTable[kind][lang]
  const href = safeActionUrl(params.actionUrl)
  const brand = sanitizeBrandName(params.brandName, href)
  const safeLogo = safeMailLogoUrl(params.brandLogoUrl)
  const supportEmail = sanitizeSupportEmail(params.supportEmail)
  const escapedHref = escapeHtml(href)
  const safeCode = params.code ? escapeHtml(params.code) : undefined
  const safeActor = params.actorLabel ? escapeHtml(params.actorLabel.trim().slice(0, 80)) : undefined
  const footerText = t.footer.replaceAll('{brand}', brand)

  // Keep paragraph 2 of login text as the exact URL for backward compatibility with parsers/tests.
  const textParts = [t.intro, href]
  if (params.code && t.codeLabel) {
    textParts.push(`${t.codeLabel}: ${params.code}`)
  }
  if (params.actorLabel?.trim()) {
    textParts.push(`— ${params.actorLabel.trim().slice(0, 80)}`)
  }
  textParts.push(footerText)
  const text = textParts.join('\n\n')

  const brandHeader = safeLogo
    ? `<img src="${escapeHtml(safeLogo)}" alt="${escapeHtml(brand)}" style="height:28px;max-width:160px;object-fit:contain;display:block;margin-bottom:14px;" />`
    : `<div style="font-size:13px;font-weight:600;letter-spacing:0.04em;color:#656562;margin-bottom:14px;">${escapeHtml(brand)}</div>`

  const codeBlock = safeCode && t.codeLabel
    ? `<div style="margin:20px 0 0;padding:14px 16px;border-radius:12px;background:#f5f5f3;border:1px solid #e5e5e1;">
        <div style="font-size:12px;color:#656562;margin-bottom:6px;">${escapeHtml(t.codeLabel)}</div>
        <code style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;word-break:break-all;color:#1a1a1a;">${safeCode}</code>
      </div>`
    : ''

  const actorLine = safeActor
    ? `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#656562;">${safeActor}</p>`
    : ''

  const supportLine = supportEmail
    ? `<div style="margin-top:6px;font-size:11px;color:#8a8a86;">${escapeHtml(supportEmail)}</div>`
    : ''

  const html = `<!doctype html>
<html lang="${lang}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(t.subject)}</title></head>
<body style="margin:0;padding:32px 16px;background:#f8f8f7;color:#1a1a1a;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text','Segoe UI',Roboto,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e5e5e1;border-radius:18px;overflow:hidden;">
    <tr>
      <td style="padding:32px 32px 24px;">
        ${brandHeader}
        <h1 style="margin:0 0 14px;font-size:22px;line-height:1.3;font-weight:600;color:#1a1a1a;">${escapeHtml(t.heading)}</h1>
        ${actorLine}
        <p style="margin:0 0 24px;font-size:15px;line-height:1.65;color:#3a3a38;">${escapeHtml(t.intro)}</p>
        <p style="margin:0 0 24px;">
          <a href="${escapedHref}" style="display:inline-block;padding:12px 22px;border-radius:10px;background:#1a1a19;color:#ffffff;text-decoration:none;font-size:15px;font-weight:500;">${escapeHtml(t.cta)}</a>
        </p>
        ${codeBlock}
        <p style="margin:${codeBlock ? '20px' : '0'} 0 8px;font-size:13px;line-height:1.5;color:#656562;">${escapeHtml(t.fallback)}</p>
        <p style="margin:0;font-size:12px;line-height:1.5;word-break:break-all;color:#656562;"><a href="${escapedHref}" style="color:#1a1a1a;">${escapedHref}</a></p>
      </td>
    </tr>
    <tr>
      <td style="padding:18px 32px 24px;border-top:1px solid #efefec;font-size:12px;line-height:1.6;color:#7a7a76;">
        ${escapeHtml(footerText)}
        ${supportLine}
      </td>
    </tr>
  </table>
</body>
</html>`

  return { subject: t.subject, text, html }
}
