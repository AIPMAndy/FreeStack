// Self-contained built-in OpenRouter text adapter.
// Compatibility invariant: import ONLY from core modules and exports that already existed in v1.0.3
// (../config, ../contracts, ../store, ./contracts, ./http-transport). Never import files introduced
// in v1.0.4+ (such as ./text-script or media/text-provider) and never intersect OPENROUTER_* fields
// onto MediaEnv so legacy projects with custom text-script.ts or custom MediaEnv declarations stay compilable.
import { ownerMode } from '../config'
import { digest, object, type MediaEnv } from '../contracts'
import type { Work } from '../store'
import { ProviderError, type TextGenerationResult, type TextProvider, type TextScript } from './contracts'
import { endpoint, readObject, validText, wire } from './http-transport'

const OPENROUTER_ORIGIN = 'https://openrouter.ai'
const OPENROUTER_CHAT_PATH = '/api/v1/chat/completions'
const OPENROUTER_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/

const LAUNCH_SCRIPT_SYSTEM_PROMPT =
  'Write in the language of the description. Output only a JSON object with copy (max 350 characters), scene (max 400 characters, portrait video visual with no text), and lines (exactly two narration lines, each at most 65 characters and spoken under six seconds: first a product introduction, second an action to take). No markup or sound directives in lines.'

const COPY_ONLY_SYSTEM_PROMPT =
  'Write concise product launch copy in the language of the description. Return only the copy.'

function systemPromptForText(launch: boolean): string {
  return launch ? LAUNCH_SCRIPT_SYSTEM_PROMPT : COPY_ONLY_SYSTEM_PROMPT
}

function parseChatCompletionScript(payload: Record<string, unknown> | null, launch: boolean): TextScript {
  if (!payload) throw new ProviderError('unknown', 'upstream_unavailable')
  const choice = Array.isArray(payload.choices) ? object(payload.choices[0]) : null
  const content = validText(object(choice?.message)?.content, 2400)
  if (!launch) return { copy: content, scene: '', lines: [] }
  let script: Record<string, unknown> | null
  try {
    script = object(JSON.parse(content))
  } catch {
    throw new ProviderError('failed', 'invalid_script')
  }
  if (!Array.isArray(script?.lines) || script.lines.length !== 2) {
    throw new ProviderError('failed', 'invalid_script')
  }
  return {
    copy: validText(script.copy, 350),
    scene: validText(script.scene, 400),
    lines: script.lines.map(line => validText(line, 65).replace(/[\r\n\t]+/g, ' ')),
  }
}

function readEnvString(env: MediaEnv, key: 'OPENROUTER_API_KEY' | 'OPENROUTER_MODEL'): string | null {
  if (!env || typeof env !== 'object') return null
  const value = (env as unknown as Record<string, unknown>)[key]
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed || null
}

export function configuredOpenRouterModel(env: MediaEnv): string | null {
  const model = readEnvString(env, 'OPENROUTER_MODEL')
  return model && OPENROUTER_MODEL_PATTERN.test(model) ? model : null
}

export class OpenRouterTextProvider implements TextProvider {
  readonly name = 'openrouter'
  private readonly env: MediaEnv
  private readonly fetcher: typeof fetch

  constructor(env: MediaEnv, fetcher: typeof fetch = fetch) {
    this.env = env
    this.fetcher = fetcher
  }

  isReady(env: MediaEnv = this.env): boolean {
    if (ownerMode(env) || env.MEDIA_ACCEPTANCE_ONLY === 'true') return false
    return Boolean(readEnvString(env, 'OPENROUTER_API_KEY') && configuredOpenRouterModel(env))
  }

  async generateCopy(work: Work, _idempotencyKey: string): Promise<TextGenerationResult> {
    if (ownerMode(this.env) || this.env.MEDIA_ACCEPTANCE_ONLY === 'true' || work.acceptance) {
      throw new ProviderError('failed', 'provider_configuration')
    }
    const apiKey = readEnvString(this.env, 'OPENROUTER_API_KEY')
    const model = configuredOpenRouterModel(this.env)
    if (!apiKey || !model) {
      throw new ProviderError('failed', 'provider_configuration')
    }
    const launch = work.input.kind === 'launch-assistant'
    const user = await digest(JSON.stringify([work.account?.accountId, work.account?.userId]))
    const response = await wire(
      this.fetcher,
      endpoint(undefined, OPENROUTER_ORIGIN, OPENROUTER_CHAT_PATH),
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'system', content: systemPromptForText(launch) }, { role: 'user', content: work.input.intro }],
          max_tokens: 768,
          user,
          stream: false,
          ...(launch ? { response_format: { type: 'json_object' } } : {}),
        }),
      },
      'submit',
    )
    const payload = await readObject(response)
    return {
      script: parseChatCompletionScript(payload, launch),
      cost: undefined,
    }
  }
}
