export {
  cloudflareMailProvider,
  cloudflareRestMailProvider,
  mailEnabled,
  parseFromHeader,
  resendMailProvider,
  resolveMailProvider,
  sendMailWithFallback,
  smtpRelayMailProvider,
} from './providers.ts'
export {
  escapeHtml,
  renderMailTemplate,
  resolveMailBrand,
  safeMailLogoUrl,
  type MailBrandOptions,
  type MailTemplateKind,
  type RenderedMail,
} from './templates.ts'
export type { MailChannel, MailEnv, MailMessage, MailProvider } from './types.ts'
