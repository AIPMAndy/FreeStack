import { ownerMode, secureOrigin } from '../config'
import { digest, type MediaEnv } from '../contracts'
import type { Work } from '../store'
import type { TextGenerationResult, TextProvider } from './contracts'
import { amount, endpoint, readObject, wire } from './http-transport'
import { parseChatCompletionScript, systemPromptForText } from './text-script'

export class BF16TextProvider implements TextProvider {
  readonly name = 'bf16'
  private readonly env: MediaEnv
  private readonly fetcher: typeof fetch

  constructor(env: MediaEnv, fetcher: typeof fetch = fetch) {
    this.env = env
    this.fetcher = fetcher
  }

  isReady(env: MediaEnv = this.env): boolean {
    return Boolean(env.BF16_API_KEY && secureOrigin(env.BF16_BASE_URL ?? 'https://api.bf16.ai'))
  }

  async generateCopy(work: Work, idempotencyKey: string): Promise<TextGenerationResult> {
    const launch = work.input.kind === 'launch-assistant'
    const system = systemPromptForText(launch)
    const user = await digest(JSON.stringify([work.account?.accountId, work.account?.userId]))
    const acceptance = Boolean(work.acceptance)
    const byok = ownerMode(this.env)
    const response = await wire(
      this.fetcher,
      endpoint(this.env.BF16_BASE_URL, 'https://api.bf16.ai', '/v1/chat/completions'),
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + this.env.BF16_API_KEY,
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
          ...(acceptance || byok ? { 'X-BF16-Include-Cost': 'true', 'X-BF16-Max-Price-Per-M-Output': '1.00' } : {}),
        },
        body: JSON.stringify({
          model: this.env.BF16_MODEL || 'deepseek/deepseek-v4.1-flash-uncensored',
          messages: [{ role: 'system', content: system }, { role: 'user', content: work.input.intro }],
          max_tokens: byok ? 540 : 768,
          ...(byok ? { reasoning_effort: 'none' } : {}),
          user,
          stream: false,
          ...(launch ? { response_format: { type: 'json_object' } } : {}),
        }),
      },
      'submit',
    )
    const payload = await readObject(response)
    const cost = amount(response.headers.get('X-BF16-Cost-USD'))
    return {
      script: parseChatCompletionScript(payload, launch),
      cost,
    }
  }
}
