/**
 * An AI provider that can answer one "pick the filters" question.
 *
 * To add a provider:
 *  1. Write a file next to this one that exports an `AiProvider`.
 *  2. Register it in `./index.ts`.
 *  3. Add its API host, key env var and auth header to `AI_HOSTS` in main/src/proxy.ts.
 */
export interface AiProvider {
  id: string
  label: string
  /** Environment variable the main process reads the API key from. */
  keyEnvVar: string
  /** Suggested models; the first one is the default. Any model ID can be typed in settings. */
  models: ReadonlyArray<{ id: string, label: string }>
  /** Sends the request and returns the model's JSON answer as text. */
  complete: (req: AiRequest) => Promise<AiCompletion>
}

export interface AiCompletion {
  text: string
  /** Model that actually answered, when the API reports it (e.g. after a fallback). */
  servedModel?: string
  usage?: {
    inputTokens?: number
    outputTokens?: number
    cachedInputTokens?: number
    thinkingTokens?: number
  }
}

export interface AiRequest {
  model: string
  /** Fixed instructions, identical across requests (cache-friendly). */
  system: string
  /** The per-item part of the prompt. */
  user: string
  /** JSON Schema the answer must follow. */
  schema: Record<string, unknown>
  /** Aborts the request (cancel or time limit); providers must pass it on. */
  signal: AbortSignal
}

/** Thrown by providers with a message that is safe to show to the player. */
export class AiProviderError extends Error {
  constructor (
    message: string,
    /** Temporary failure (overloaded, rate limited, server error): worth one retry. */
    readonly retryable = false
  ) {
    super(message)
  }
}

/** Base URL that routes a request through the app's local proxy (the main process adds the API key). */
export function proxied (host: string): string {
  return `${window.location.origin}/proxy/${host}`
}
