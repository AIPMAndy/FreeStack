export const languageNames = {
  en: 'English',
  zh: '简体中文',
  ja: '日本語',
  ko: '한국어',
  de: 'Deutsch',
  fr: 'Français',
  es: 'Español',
  pt: 'Português',
} as const

export type Locale = keyof typeof languageNames

export interface Messages {
  readonly workspace: string
  readonly examples: string
  readonly tag: string
  readonly title: string
  readonly accent: string
  readonly subtitle: string
  readonly brief: string
  readonly placeholder: string
  readonly useExample: string
  readonly samplePrompt: string
  readonly generate: string
  readonly generating: string
  readonly sampleNotice: string
  readonly sample: string
  readonly preview: string
  readonly sampleTitle: string
  readonly empty: string
  readonly ready: string
  readonly download: string
  readonly bundle: string
  readonly copy: string
  readonly image: string
  readonly voice: string
  readonly captions: string
  readonly film: string
  readonly clean: string
  readonly agent: string
  readonly login: string
  readonly code: string
  readonly signOut: string
  readonly badCode: string
  readonly unavailable: string
  readonly error: string
  readonly downloadError: string
  readonly downloaded: string
  readonly language: string
  readonly analytics: string
  readonly connect: string
  readonly analyticsHint: string
  readonly skip: string
  readonly videoLabel: string
  readonly agentDocs: string
  readonly agentResult: string
  readonly blankTitle: string
  readonly blankHint: string
  readonly optional: string
  readonly clear: string
  readonly video: string
  readonly copyGuide: string
  readonly copied: string
  readonly unlock: string
  readonly downloading: string
  readonly cancelDownload: string
  readonly downloadCanceled: string
}

export type MessageKey = keyof Messages

export type InterpolationParams = Record<string, string | number>

/**
 * Type-safe template placeholder interpolation (replaces `{name}` tokens).
 */
export function formatMessage(template: string, params?: InterpolationParams): string {
  if (!params) return template
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) =>
    Object.hasOwn(params, key) ? String(params[key]) : match,
  )
}
