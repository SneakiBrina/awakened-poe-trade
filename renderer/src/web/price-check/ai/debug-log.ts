import { AppConfig } from '@/web/Config'
import type { PriceCheckWidget } from '@/web/overlay/interfaces'

/**
 * Appends one record to the AI debug log (apt-data/ai-filter-picks.jsonl,
 * written by main/src/host-files/fork-log.ts). Never throws, never blocks.
 */
export function logAiEvent (record: Record<string, unknown>) {
  if (!isEnabled()) return
  fetch('/fork-log/ai', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(record)
  }).catch(() => {})
}

/** Opens apt-data (debug log, unrecognized.json, ai-keys.json). */
export function openAiLogFolder () {
  fetch('/fork-log/open').catch(() => {})
}

function isEnabled () {
  return AppConfig<PriceCheckWidget>('price-check')?.aiDebugLog ?? true
}
