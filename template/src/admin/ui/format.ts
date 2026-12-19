import { useMemo } from 'react'
import { formatEpoch, formatMoney } from './api'
import { useAdminLocale, type AdminLocale } from './i18n'

export function formatEpochPrecise(
  epochSec: number | null | undefined,
  locale: AdminLocale = 'en',
): string {
  if (!epochSec || !Number.isFinite(epochSec)) return '—'
  const ms = epochSec < 1e11 ? epochSec * 1000 : epochSec
  try {
    return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      fractionalSecondDigits: 3,
      hour12: false,
      timeZoneName: 'short',
    }).format(new Date(ms))
  } catch {
    return new Date(ms).toISOString().replace('T', ' ').replace('Z', '')
  }
}

export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const rounded = Math.round(value * 10) / 10
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}%`
}

export function useAdminFormatters() {
  const { locale } = useAdminLocale()
  return useMemo(
    () => ({
      locale,
      formatMoney: (minor: number | null | undefined, currency = 'USD') =>
        formatMoney(minor, currency, locale),
      formatEpoch: (epoch: number | null | undefined) => formatEpoch(epoch, locale),
      formatEpochPrecise: (epoch: number | null | undefined) => formatEpochPrecise(epoch, locale),
      formatNumber: (value: number) => value.toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US'),
      formatPercent,
    }),
    [locale],
  )
}
