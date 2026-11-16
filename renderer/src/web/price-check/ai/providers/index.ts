import type { AiProvider } from './types'
import { anthropic } from './anthropic'
import { gemini } from './gemini'

export type { AiProvider } from './types'

/** All available providers; the first one is the default. */
export const AI_PROVIDERS: readonly AiProvider[] = [anthropic, gemini]

export function getProvider (id: string | undefined): AiProvider {
  return AI_PROVIDERS.find(p => p.id === id) ?? AI_PROVIDERS[0]
}

/** The model configured for this provider, or its default when none is set. */
export function resolveModel (provider: AiProvider, models: Record<string, string> | undefined): string {
  return models?.[provider.id]?.trim() || provider.models[0].id
}
