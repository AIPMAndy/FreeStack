export type MailChannel = 'cloudflare' | 'cloudflare_rest' | 'resend' | 'smtp_relay'

export interface MailMessage {
  from: string
  to: string
  subject: string
  text: string
  html?: string
}

export interface MailProvider {
  readonly channel: MailChannel
  send(message: MailMessage): Promise<void>
}

export interface MailEnv {
  COMMERCE_MAIL_PROVIDER?: string
  COMMERCE_EMAIL_FROM?: string
  COMMERCE_EMAIL?: { send(message: { from: string; to: string; subject: string; text: string; html?: string }): Promise<unknown> }
  COMMERCE_CF_EMAIL_ACCOUNT_ID?: string
  COMMERCE_CF_EMAIL_API_TOKEN?: string
  COMMERCE_RESEND_API_KEY?: string
  COMMERCE_SMTP_RELAY_URL?: string
  COMMERCE_SMTP_RELAY_TOKEN?: string
  COMMERCE_MODE?: string
}
