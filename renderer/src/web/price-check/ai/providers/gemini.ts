import { AiProviderError, proxied, type AiProvider } from './types'

// Uses the generateContent REST endpoint (still supported; Google's newer
// "Interactions" API would also work if this is ever retired).
const HOST = 'generativelanguage.googleapis.com'

interface GenerateContentResponse {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string, thought?: boolean }> }
    finishReason?: string
  }>
  promptFeedback?: { blockReason?: string }
  usageMetadata?: {
    promptTokenCount?: number
    candidatesTokenCount?: number
    cachedContentTokenCount?: number
    thoughtsTokenCount?: number
  }
  modelVersion?: string
  error?: { message?: string }
}

export const gemini: AiProvider = {
  id: 'gemini',
  label: 'Gemini (Google)',
  keyEnvVar: 'GEMINI_API_KEY',
  models: [
    { id: 'gemini-3.5-flash-lite', label: '3.5 Flash-Lite (large free tier)' },
    { id: 'gemini-3.8-flash', label: '3.8 Flash' }
  ],

  async complete (req) {
    let res: Response
    try {
      res = await fetch(`${proxied(HOST)}/v1beta/models/${encodeURIComponent(req.model)}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: req.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: req.system }] },
          contents: [{ role: 'user', parts: [{ text: req.user }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            responseJsonSchema: req.schema,
            thinkingConfig: { thinkingLevel: 'LOW' }
          }
        })
      })
    } catch {
      // (an abort is reported by the caller, which knows whether it was a cancel or the time limit)
      throw new AiProviderError('Could not reach the Gemini API.', true)
    }

    let data: GenerateContentResponse
    try {
      data = await res.json() as GenerateContentResponse
    } catch {
      throw new AiProviderError(`Gemini API error ${res.status}.`, res.status >= 500)
    }

    if (!res.ok) {
      if (res.status === 429) throw new AiProviderError('Rate limited or out of free quota, try again later.', true)
      if (res.status === 404) throw new AiProviderError('Unknown model ID.')
      // 503 "model is currently experiencing high demand", and other server errors
      throw new AiProviderError(data.error?.message ?? `Gemini API error ${res.status}.`, res.status >= 500)
    }
    if (data.promptFeedback?.blockReason) {
      throw new AiProviderError(`Gemini blocked the request (${data.promptFeedback.blockReason}).`)
    }

    const candidate = data.candidates?.[0]
    if (candidate?.finishReason === 'MAX_TOKENS') {
      throw new AiProviderError('Gemini ran out of output tokens.')
    }
    const text = (candidate?.content?.parts ?? [])
      .filter(p => !p.thought)
      .map(p => p.text ?? '')
      .join('')
    if (!text) {
      throw new AiProviderError(`Gemini returned no answer (${candidate?.finishReason ?? 'unknown reason'}).`)
    }
    return {
      text,
      servedModel: data.modelVersion,
      usage: {
        inputTokens: data.usageMetadata?.promptTokenCount,
        outputTokens: data.usageMetadata?.candidatesTokenCount,
        cachedInputTokens: data.usageMetadata?.cachedContentTokenCount,
        thinkingTokens: data.usageMetadata?.thoughtsTokenCount
      }
    }
  }
}
