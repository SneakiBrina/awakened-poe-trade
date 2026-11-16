import Anthropic from '@anthropic-ai/sdk'
import { AiProviderError, proxied, type AiProvider } from './types'

let _client: Anthropic | undefined
function client () {
  _client ??= new Anthropic({
    // The main process replaces this with the real key (see main/src/proxy.ts).
    apiKey: 'added-by-main-process',
    baseURL: proxied('api.anthropic.com'),
    dangerouslyAllowBrowser: true,
    // retries and the time limit are handled in ../filter-picks.ts
    maxRetries: 0,
    timeout: 60_000
  })
  return _client
}

export const anthropic: AiProvider = {
  id: 'anthropic',
  label: 'Claude (Anthropic)',
  keyEnvVar: 'ANTHROPIC_API_KEY',
  models: [
    { id: 'claude-opus-5-5', label: 'Opus 5.5' },
    { id: 'claude-haiku-5-5', label: 'Haiku 5.5 (cheaper, faster)' }
  ],

  async complete (req) {
    // Haiku has no server-side refusal fallback.
    const useFallbacks = !req.model.startsWith('claude-haiku')

    let response: Anthropic.Beta.BetaMessage
    try {
      response = await client().beta.messages.create({
        model: req.model,
        max_tokens: 4000,
        ...(useFallbacks
          ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }
          : {}),
        output_config: {
          effort: 'low',
          format: { type: 'json_schema', schema: req.schema }
        },
        system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: req.user }]
      }, { signal: req.signal })
    } catch (err) {
      throw new AiProviderError(describeError(err), isRetryable(err))
    }

    if (response.stop_reason === 'refusal') {
      throw new AiProviderError('Claude declined to pick filters for this item.')
    }
    if (response.stop_reason === 'max_tokens') {
      throw new AiProviderError('Claude ran out of output tokens.')
    }

    return {
      text: response.content
        .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
        .map(b => b.text)
        .join(''),
      servedModel: response.model,
      usage: {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
        cachedInputTokens: response.usage.cache_read_input_tokens ?? undefined
      }
    }
  }
}

function isRetryable (err: unknown): boolean {
  return err instanceof Anthropic.RateLimitError ||
    err instanceof Anthropic.InternalServerError || // includes 529 overloaded
    (err instanceof Anthropic.APIConnectionError && !(err instanceof Anthropic.APIConnectionTimeoutError))
}

function describeError (err: unknown): string {
  if (err instanceof Anthropic.AuthenticationError) {
    return (err.error as { error?: { message?: string } } | undefined)?.error?.message ??
      'Invalid or missing API key.'
  }
  if (err instanceof Anthropic.NotFoundError) return 'Unknown model ID.'
  if (err instanceof Anthropic.RateLimitError) return 'Rate limited, try again shortly.'
  if (err instanceof Anthropic.APIConnectionTimeoutError) return 'Took too long to answer.'
  if (err instanceof Anthropic.APIConnectionError) return 'Could not reach the Claude API.'
  if (err instanceof Anthropic.APIError) return `API error ${err.status ?? ''}: ${err.message}`
  return (err as Error).message
}
