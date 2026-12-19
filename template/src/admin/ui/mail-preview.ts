/**
 * Client-safe, zero-dependency 8-language transactional mail HTML preview builder.
 * Renders inside `<iframe sandbox="" srcDoc={...} />` so site owners can inspect
 * brand identity, raster logo safety (SVG filtered), and localization before sending.
 */

export type MailPreviewKind = 'login' | 'password_reset' | 'email_verify' | 'team_invite' | 'ticket_reply'
export type MailPreviewLocale = 'en' | 'zh' | 'ja' | 'ko' | 'de' | 'fr' | 'es' | 'pt'

export const MAIL_PREVIEW_LOCALES: ReadonlyArray<{ readonly code: MailPreviewLocale; readonly label: string }> = [
  { code: 'en', label: 'English (en)' },
  { code: 'zh', label: '简体中文 (zh)' },
  { code: 'ja', label: '日本語 (ja)' },
  { code: 'ko', label: '한국어 (ko)' },
  { code: 'de', label: 'Deutsch (de)' },
  { code: 'fr', label: 'Français (fr)' },
  { code: 'es', label: 'Español (es)' },
  { code: 'pt', label: 'Português (pt)' },
]

export const MAIL_PREVIEW_KINDS: ReadonlyArray<{ readonly id: MailPreviewKind; readonly en: string; readonly zh: string }> = [
  { id: 'login', en: 'Sign-In Link', zh: '登录链接' },
  { id: 'email_verify', en: 'Verify Email', zh: '邮箱验证' },
  { id: 'password_reset', en: 'Password Reset', zh: '重置密码' },
  { id: 'team_invite', en: 'Team Invite', zh: '团队邀请' },
  { id: 'ticket_reply', en: 'Ticket Reply', zh: '工单回复' },
]

interface MailCopy {
  readonly subject: string
  readonly heading: string
  readonly intro: string
  readonly cta: string
  readonly fallback: string
  readonly footer: string
  readonly sampleSnippet?: string
}

const COPY_TABLE: Record<MailPreviewKind, Record<MailPreviewLocale, MailCopy>> = {
  login: {
    en: { subject: 'Sign in to {brand}', heading: 'Confirm your sign-in', intro: 'Use the button below to complete signing in. This one-time link expires in 15 minutes.', cta: 'Confirm sign-in', fallback: 'If the button does not work, copy this link:', footer: 'Sent by {brand} account security. Never forward sign-in links.' },
    zh: { subject: '登录 {brand}', heading: '确认登录账户', intro: '点击下方按钮即可完成安全登录，此一次性链接将在 15 分钟后失效。', cta: '确认登录', fallback: '如果按钮无法点击，请复制以下链接打开：', footer: '由 {brand} 账户安全服务发送，请勿向他人转发此链接。' },
    ja: { subject: '{brand} へのログイン', heading: 'ログインを確認してください', intro: '下のボタンからサインインを完了してください。リンクは15分間有効です。', cta: 'ログインを確認', fallback: 'ボタンが開かない場合はリンクをコピーしてください：', footer: '{brand} アカウントセキュリティより送信されました。' },
    ko: { subject: '{brand} 로그인', heading: '로그인을 확인해 주세요', intro: '아래 버튼을 눌러 안전하게 로그인하세요. 링크는 15분 후 만료됩니다.', cta: '로그인 확인', fallback: '버튼이 작동하지 않으면 링크를 복사하세요:', footer: '{brand} 계정 보안 서비스에서 발송되었습니다.' },
    de: { subject: 'Bei {brand} anmelden', heading: 'Anmeldung bestätigen', intro: 'Öffne diesen Link innerhalb von 15 Minuten, um dich sicher anzumelden.', cta: 'Anmeldung bestätigen', fallback: 'Alternativ diesen Link kopieren:', footer: 'Gesendet von {brand} Kontoschutz.' },
    fr: { subject: 'Connexion à {brand}', heading: 'Confirmez votre connexion', intro: 'Utilisez le bouton ci-dessous dans les 15 minutes pour vous connecter.', cta: 'Confirmer la connexion', fallback: 'Ou copiez ce lien :', footer: 'Envoyé par la sécurité de compte {brand}.' },
    es: { subject: 'Inicia sesión en {brand}', heading: 'Confirma tu acceso', intro: 'Usa el botón de abajo dentro de 15 minutos para iniciar sesión.', cta: 'Confirmar acceso', fallback: 'O copia este enlace:', footer: 'Enviado por la seguridad de cuenta de {brand}.' },
    pt: { subject: 'Entrar em {brand}', heading: 'Confirme seu acesso', intro: 'Use o botão abaixo em até 15 minutos para entrar na sua conta.', cta: 'Confirmar acesso', fallback: 'Ou copie este link:', footer: 'Enviado pela segurança de conta {brand}.' },
  },
  email_verify: {
    en: { subject: 'Verify your email for {brand}', heading: 'Verify your email address', intro: 'Confirm your email address to activate billing receipts, security alerts, and workspace recovery.', cta: 'Verify email', fallback: 'Or copy and open this link:', footer: '{brand} · Email verification link expires in 24 hours.' },
    zh: { subject: '验证你在 {brand} 的邮箱', heading: '验证你的电子邮箱', intro: '完成邮箱验证后即可接收账单收据、安全提醒与账户恢复链接。', cta: '立即验证邮箱', fallback: '或复制以下链接打开：', footer: '{brand} · 验证链接 24 小时内有效。' },
    ja: { subject: '{brand} メールアドレスの確認', heading: 'メールアドレスを確認', intro: '領収書やセキュリティ通知を受け取るために確認を完了してください。', cta: 'メールを確認', fallback: 'またはリンクをコピー：', footer: '{brand} · リンクは24時間有効です。' },
    ko: { subject: '{brand} 이메일 인증', heading: '이메일 주소 인증', intro: '영수증과 보안 알림을 받으려면 이메일을 인증해 주세요.', cta: '이메일 인증', fallback: '또는 아래 링크를 복사하세요:', footer: '{brand} · 인증 링크는 24시간 유효합니다.' },
    de: { subject: 'E-Mail für {brand} bestätigen', heading: 'E-Mail-Adresse bestätigen', intro: 'Bestätige deine E-Mail-Adresse für Rechnungen und Sicherheitsmeldungen.', cta: 'E-Mail bestätigen', fallback: 'Oder Link kopieren:', footer: '{brand} · 24 Stunden gültig.' },
    fr: { subject: 'Vérifiez votre e-mail {brand}', heading: 'Vérifiez votre adresse e-mail', intro: 'Confirmez votre adresse pour activer les reçus et alertes de sécurité.', cta: 'Vérifier l’e-mail', fallback: 'Ou copiez ce lien :', footer: '{brand} · Valide 24 heures.' },
    es: { subject: 'Verifica tu correo en {brand}', heading: 'Verifica tu correo electrónico', intro: 'Confirma tu correo para recibir recibos y avisos de seguridad.', cta: 'Verificar correo', fallback: 'O copia este enlace:', footer: '{brand} · Válido por 24 horas.' },
    pt: { subject: 'Verifique seu e-mail no {brand}', heading: 'Verifique seu endereço de e-mail', intro: 'Confirme seu e-mail para receber recibos e alertas de segurança.', cta: 'Verificar e-mail', fallback: 'Ou copie este link:', footer: '{brand} · Válido por 24 horas.' },
  },
  password_reset: {
    en: { subject: 'Reset your {brand} password', heading: 'Reset your password', intro: 'Open this link within 15 minutes to choose a new password. Existing sessions will be signed out.', cta: 'Reset password', fallback: 'Or copy and open this link:', footer: '{brand} · All previous sessions are revoked after password reset.' },
    zh: { subject: '重置你的 {brand} 登录密码', heading: '重置登录密码', intro: '请在 15 分钟内点击下方按钮设置新密码。重置完成后原有全部会话将自动退出。', cta: '重置密码', fallback: '或复制以下链接打开：', footer: '{brand} · 密码重置后全部历史登录会话自动失效。' },
    ja: { subject: '{brand} パスワードの再設定', heading: 'パスワードを再設定', intro: '15分以内にリンクを開いて新しいパスワードを設定してください。', cta: 'パスワードを再設定', fallback: 'またはリンクをコピー：', footer: '{brand} · 再設定後、既存セッションは終了します。' },
    ko: { subject: '{brand} 비밀번호 재설정', heading: '비밀번호 재설정', intro: '15분 이내에 링크를 열어 새 비밀번호를 설정하세요.', cta: '비밀번호 재설정', fallback: '또는 아래 링크를 복사하세요:', footer: '{brand} · 재설정 후 모든 기존 세션이 로그아웃됩니다.' },
    de: { subject: '{brand} Passwort zurücksetzen', heading: 'Passwort zurücksetzen', intro: 'Öffne diesen Link innerhalb von 15 Minuten für ein neues Passwort.', cta: 'Passwort zurücksetzen', fallback: 'Oder Link kopieren:', footer: '{brand} · Alle bisherigen Sitzungen werden beendet.' },
    fr: { subject: 'Réinitialiser votre mot de passe {brand}', heading: 'Réinitialiser votre mot de passe', intro: 'Ouvrez ce lien sous 15 minutes pour choisir un nouveau mot de passe.', cta: 'Réinitialiser', fallback: 'Ou copiez ce lien :', footer: '{brand} · Toutes les sessions existantes seront déconnectées.' },
    es: { subject: 'Restablecer contraseña de {brand}', heading: 'Restablecer tu contraseña', intro: 'Abre este enlace en 15 minutos para elegir una nueva contraseña.', cta: 'Restablecer contraseña', fallback: 'O copia este enlace:', footer: '{brand} · Se cerrarán todas las sesiones anteriores.' },
    pt: { subject: 'Redefinir senha do {brand}', heading: 'Redefinir sua senha', intro: 'Abra este link em até 15 minutos para definir uma nova senha.', cta: 'Redefinir senha', fallback: 'Ou copie este link:', footer: '{brand} · Todas as sessões anteriores serão encerradas.' },
  },
  team_invite: {
    en: { subject: 'You were invited to a {brand} workspace', heading: 'Join your team workspace', intro: 'A teammate invited you to collaborate on shared credits, billing, and projects inside {brand}.', cta: 'Accept invitation', fallback: 'Or open this invitation link:', footer: '{brand} · Invitation link expires in 7 days.' },
    zh: { subject: '你受邀加入 {brand} 团队工作区', heading: '加入团队协作空间', intro: '你的同事邀请你加入 {brand} 团队空间，共享积分池与项目资源。', cta: '接受邀请', fallback: '或复制以下邀请链接：', footer: '{brand} · 团队邀请链接 7 天内有效。' },
    ja: { subject: '{brand} チームへの招待', heading: 'チームワークスペースに参加', intro: '{brand} の共有ワークスペースに招待されました。', cta: '招待を承認', fallback: 'または招待リンクをコピー：', footer: '{brand} · 招待は7日間有効です。' },
    ko: { subject: '{brand} 팀 워크스페이스 초대', heading: '팀 워크스페이스 참여', intro: '{brand} 공유 워크스페이스에 초대되었습니다.', cta: '초대 수락', fallback: '또는 초대 링크를 복사하세요:', footer: '{brand} · 초대 링크는 7일간 유효합니다.' },
    de: { subject: 'Einladung zum {brand}-Workspace', heading: 'Team-Workspace beitreten', intro: 'Du wurdest eingeladen, im gemeinsamen {brand}-Workspace zusammenzuarbeiten.', cta: 'Einladung annehmen', fallback: 'Oder Link kopieren:', footer: '{brand} · 7 Tage gültig.' },
    fr: { subject: 'Invitation à un espace {brand}', heading: 'Rejoignez votre équipe', intro: 'Vous avez été invité à collaborer dans un espace partagé {brand}.', cta: 'Accepter l’invitation', fallback: 'Ou copiez ce lien :', footer: '{brand} · Valide 7 jours.' },
    es: { subject: 'Invitación al espacio de {brand}', heading: 'Únete a tu equipo', intro: 'Te han invitado a colaborar en un espacio compartido de {brand}.', cta: 'Aceptar invitación', fallback: 'O copia este enlace:', footer: '{brand} · Válido por 7 días.' },
    pt: { subject: 'Convite para o workspace {brand}', heading: 'Junte-se à sua equipe', intro: 'Você foi convidado para colaborar em um workspace compartilhado no {brand}.', cta: 'Aceitar convite', fallback: 'Ou copie este link:', footer: '{brand} · Válido por 7 dias.' },
  },
  ticket_reply: {
    en: { subject: 'New reply on your {brand} support ticket', heading: 'Your support ticket has a new reply', intro: 'Our team responded to "Need VAT invoice PDF for December Pro subscription":', cta: 'View conversation', fallback: 'Or open your support inbox directly:', footer: '{brand} Support · Reply directly inside your account inbox.', sampleSnippet: 'Hi Maya, we have verified your order and attached the updated VAT invoice to your billing page.' },
    zh: { subject: '你的 {brand} 客服工单收到了新回复', heading: '你的客服工单有新进展', intro: '客服团队已回复你的工单「需要 12 月 Pro 订阅增值税发票 PDF」：', cta: '查看工单详情', fallback: '或复制以下链接查看完整对话：', footer: '{brand} 客户支持 · 可在账户中心随时继续追问。', sampleSnippet: '您好 Maya，已核实您的订单，更新后的增值税发票 PDF 已同步至账单页面。' },
    ja: { subject: '{brand} サポートチケットに返信があります', heading: 'チケットに新しい返信が届きました', intro: 'サポートチームからお問い合わせへの返信が届きました：', cta: '会話を見る', fallback: 'またはリンクを開く：', footer: '{brand} サポート', sampleSnippet: 'ご注文を確認し、請求書PDFをアカウント画面に追加いたしました。' },
    ko: { subject: '{brand} 지원 티켓에 새 답변이 도착했습니다', heading: '지원 티켓 새 답변', intro: '지원팀이 문의하신 티켓에 답변을 남겼습니다:', cta: '대화 보기', fallback: '또는 아래 링크를 여세요:', footer: '{brand} 고객 지원', sampleSnippet: '주문을 확인했으며 업데이트된 세금계산서 PDF를 결제 페이지에 업로드했습니다.' },
    de: { subject: 'Neue Antwort zu deinem {brand}-Ticket', heading: 'Neue Support-Antwort', intro: 'Unser Team hat auf deine Anfrage geantwortet:', cta: 'Konversation öffnen', fallback: 'Oder Link kopieren:', footer: '{brand} Support', sampleSnippet: 'Wir haben deine Bestellung geprüft und die aktualisierte Rechnung bereitgestellt.' },
    fr: { subject: 'Nouvelle réponse à votre ticket {brand}', heading: 'Nouvelle réponse du support', intro: 'Notre équipe a répondu à votre demande :', cta: 'Voir la conversation', fallback: 'Ou copiez ce lien :', footer: 'Support {brand}', sampleSnippet: 'Nous avons vérifié votre commande et mis à jour votre facture TVA.' },
    es: { subject: 'Nueva respuesta en tu ticket de {brand}', heading: 'Tu ticket tiene una nueva respuesta', intro: 'Nuestro equipo ha respondido a tu consulta:', cta: 'Ver conversación', fallback: 'O copia este enlace:', footer: 'Soporte de {brand}', sampleSnippet: 'Hemos verificado tu pedido y adjuntado la factura actualizada en tu cuenta.' },
    pt: { subject: 'Nova resposta no seu ticket {brand}', heading: 'Seu ticket recebeu uma resposta', intro: 'Nossa equipe respondeu à sua solicitação:', cta: 'Ver conversa', fallback: 'Ou copie este link:', footer: 'Suporte {brand}', sampleSnippet: 'Verificamos seu pedido e disponibilizamos a fatura atualizada em sua conta.' },
  },
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function isSafeRasterLogo(raw: string | null | undefined): string | null {
  if (!raw) return null
  try {
    const u = new URL(raw.trim())
    if (u.protocol !== 'https:') return null
    if (/\.svg(?:$|\?)/i.test(u.pathname)) return null
    return u.href
  } catch {
    return null
  }
}

export function buildMailPreviewHtml(options: {
  readonly kind: MailPreviewKind
  readonly locale: MailPreviewLocale
  readonly brandName?: string | null
  readonly brandLogoUrl?: string | null
  readonly supportEmail?: string | null
  readonly origin?: string
}): { readonly subject: string; readonly html: string } {
  const brand = options.brandName?.trim() || 'Your Product'
  const copy = COPY_TABLE[options.kind][options.locale] ?? COPY_TABLE[options.kind].en
  const subject = copy.subject.replaceAll('{brand}', brand)
  const heading = copy.heading.replaceAll('{brand}', brand)
  const intro = copy.intro.replaceAll('{brand}', brand)
  const footer = copy.footer.replaceAll('{brand}', brand)
  const safeLogo = isSafeRasterLogo(options.brandLogoUrl)
  const rawOrigin = options.origin?.trim() || 'https://app.example.com'
  const baseOrigin = rawOrigin.startsWith('https://') || rawOrigin.startsWith('http://localhost') || rawOrigin.startsWith('http://127.0.0.1')
    ? rawOrigin.replace(/\/+$/, '')
    : 'https://app.example.com'
  const sampleUrl = `${baseOrigin}/account?lang=${options.locale}`

  const brandHeader = safeLogo
    ? `<img src="${escapeHtml(safeLogo)}" alt="${escapeHtml(brand)}" style="height:28px;max-width:160px;object-fit:contain;display:block;margin-bottom:14px;" />`
    : `<div style="font-size:13px;font-weight:600;letter-spacing:0.04em;color:#656562;margin-bottom:14px;">${escapeHtml(brand)}</div>`

  const codeBlock = copy.sampleSnippet
    ? `<div style="margin:20px 0 0;padding:14px 16px;border-radius:12px;background:#f5f5f3;border:1px solid #e5e5e1;">
        <div style="font-size:12px;color:#656562;margin-bottom:6px;">${escapeHtml(copy.sampleSnippet)}</div>
      </div>`
    : ''

  const supportLine = options.supportEmail?.trim()
    ? `<div style="margin-top:6px;font-size:11px;color:#8a8a86;">${escapeHtml(options.supportEmail.trim())}</div>`
    : ''

  const html = `<!doctype html>
<html lang="${options.locale}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:32px 16px;background:#f8f8f7;color:#1a1a1a;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text','Segoe UI',Roboto,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e5e5e1;border-radius:18px;overflow:hidden;">
    <tr>
      <td style="padding:32px 32px 24px;">
        ${brandHeader}
        <h1 style="margin:0 0 14px;font-size:22px;line-height:1.3;font-weight:600;color:#1a1a1a;">${escapeHtml(heading)}</h1>
        <p style="margin:0 0 24px;font-size:15px;line-height:1.65;color:#3a3a38;">${escapeHtml(intro)}</p>
        <p style="margin:0 0 24px;">
          <a href="${escapeHtml(sampleUrl)}" style="display:inline-block;padding:12px 22px;border-radius:10px;background:#1a1a19;color:#ffffff;text-decoration:none;font-size:15px;font-weight:500;">${escapeHtml(copy.cta)}</a>
        </p>
        ${codeBlock}
        <p style="margin:${codeBlock ? '20px' : '0'} 0 8px;font-size:13px;line-height:1.5;color:#656562;">${escapeHtml(copy.fallback)}</p>
        <p style="margin:0;font-size:12px;line-height:1.5;word-break:break-all;color:#656562;"><a href="${escapeHtml(sampleUrl)}" style="color:#1a1a1a;">${escapeHtml(sampleUrl)}</a></p>
      </td>
    </tr>
    <tr>
      <td style="padding:18px 32px 24px;border-top:1px solid #efefec;font-size:12px;line-height:1.6;color:#7a7a76;">
        ${escapeHtml(footer)}
        ${supportLine}
      </td>
    </tr>
  </table>
</body>
</html>`

  return { subject, html }
}
