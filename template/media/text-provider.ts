export const textProviders = ['bf16', 'openrouter'] as const
export type MediaTextProvider = typeof textProviders[number]

const openRouterModelPattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/

export interface TextProviderMediaInput {
  ownerMode?: unknown
  acceptanceOnly?: unknown
  textProvider?: unknown
  bf16Model?: unknown
  openrouterModel?: unknown
  units?: Record<string, number>
}

export interface ResolvedTextProviderConfig {
  provider: MediaTextProvider
  needsText: boolean
  secretKey: 'BF16_API_KEY' | 'OPENROUTER_API_KEY' | null
  modelBinding: { key: 'BF16_MODEL' | 'OPENROUTER_MODEL'; value: string } | null
  selectorBinding: { key: 'MEDIA_TEXT_PROVIDER'; value: 'openrouter' } | null
}

export function validOpenRouterModel(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed && openRouterModelPattern.test(trimmed) ? trimmed : null
}

export function resolveTextProviderConfig(media: TextProviderMediaInput | undefined): ResolvedTextProviderConfig {
  if (media?.ownerMode !== undefined && typeof media.ownerMode !== 'boolean') {
    throw new Error('Use a JSON boolean for media.ownerMode.')
  }
  if (media?.acceptanceOnly !== undefined && typeof media.acceptanceOnly !== 'boolean') {
    throw new Error('Use a JSON boolean for media.acceptanceOnly.')
  }
  const raw = media?.textProvider
  let provider: MediaTextProvider = 'bf16'
  if (raw !== undefined) {
    if (typeof raw !== 'string' || !textProviders.includes(raw.trim().toLowerCase() as MediaTextProvider)) {
      throw new Error('Use bf16 or openrouter for media.textProvider.')
    }
    provider = raw.trim().toLowerCase() as MediaTextProvider
  }

  if (media?.ownerMode === true && (provider !== 'bf16' || media.openrouterModel !== undefined)) {
    throw new Error(
      'Owner studio currently supports only the default BF16.ai + EvoLink provider pair. Use standard Commerce live media for OpenRouter, or remove media.textProvider and media.openrouterModel.',
    )
  }

  if (media?.acceptanceOnly === true && (provider !== 'bf16' || media.openrouterModel !== undefined)) {
    throw new Error(
      'Paid acceptance mode currently supports only the default BF16.ai + EvoLink provider pair. Use standard Commerce live media for OpenRouter.',
    )
  }

  const prices = media?.units ?? {}
  const needsText = Boolean(prices['launch-assistant'] || prices['agent-api'])

  if (provider === 'openrouter') {
    if (media?.bf16Model !== undefined) {
      throw new Error('Remove media.bf16Model when media.textProvider is openrouter; set media.openrouterModel instead.')
    }
    const model = media?.openrouterModel === undefined ? null : validOpenRouterModel(media.openrouterModel)
    if (media?.openrouterModel !== undefined && !model) {
      throw new Error('Set media.openrouterModel to an explicit OpenRouter model ID without whitespace.')
    }
    if (needsText && !model) {
      throw new Error('Set media.openrouterModel to an explicit OpenRouter model ID when media.textProvider is openrouter.')
    }
    return {
      provider: 'openrouter',
      needsText,
      secretKey: needsText ? 'OPENROUTER_API_KEY' : null,
      modelBinding: needsText && model ? { key: 'OPENROUTER_MODEL', value: model } : null,
      selectorBinding: needsText ? { key: 'MEDIA_TEXT_PROVIDER', value: 'openrouter' } : null,
    }
  }

  if (media?.openrouterModel !== undefined) {
    throw new Error('Set media.textProvider to "openrouter" before configuring media.openrouterModel.')
  }

  const bf16Model = typeof media?.bf16Model === 'string' && media.bf16Model ? media.bf16Model : null
  return {
    provider: 'bf16',
    needsText,
    secretKey: needsText ? 'BF16_API_KEY' : null,
    modelBinding: bf16Model ? { key: 'BF16_MODEL', value: bf16Model } : null,
    selectorBinding: null,
  }
}
