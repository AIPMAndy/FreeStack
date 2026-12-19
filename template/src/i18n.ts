import { de } from './i18n/de.ts'
import { en } from './i18n/en.ts'
import { es } from './i18n/es.ts'
import { fr } from './i18n/fr.ts'
import { ja } from './i18n/ja.ts'
import { ko } from './i18n/ko.ts'
import { pt } from './i18n/pt.ts'
import {
  formatMessage,
  languageNames,
  type InterpolationParams,
  type Locale,
  type MessageKey,
  type Messages,
} from './i18n/types.ts'
import { zh } from './i18n/zh.ts'

export {
  formatMessage,
  languageNames,
  type InterpolationParams,
  type Locale,
  type MessageKey,
  type Messages,
}

export const translations = {
  en,
  zh,
  ja,
  ko,
  de,
  fr,
  es,
  pt,
} as const satisfies Record<Locale, Messages>

export function getMessages(locale: Locale): Messages {
  return translations[locale] ?? translations.en
}
