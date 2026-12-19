import { object } from '../contracts'
import { ProviderError, type TextScript } from './contracts'
import { validText } from './http-transport'

export const LAUNCH_SCRIPT_SYSTEM_PROMPT =
  'Write in the language of the description. Output only a JSON object with copy (max 350 characters), scene (max 400 characters, portrait video visual with no text), and lines (exactly two narration lines, each at most 65 characters and spoken under six seconds: first a product introduction, second an action to take). No markup or sound directives in lines.'

export const COPY_ONLY_SYSTEM_PROMPT =
  'Write concise product launch copy in the language of the description. Return only the copy.'

export function systemPromptForText(launch: boolean): string {
  return launch ? LAUNCH_SCRIPT_SYSTEM_PROMPT : COPY_ONLY_SYSTEM_PROMPT
}

export function parseChatCompletionScript(payload: Record<string, unknown> | null, launch: boolean): TextScript {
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
