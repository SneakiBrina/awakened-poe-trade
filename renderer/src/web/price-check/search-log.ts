import { AppConfig } from '@/web/Config'
import type { PriceCheckWidget } from '@/web/overlay/interfaces'
import type { ParsedItem } from '@/parser'

/**
 * Appends one record per price-check search to apt-data/searches.jsonl
 * (written by main/src/host-files/fork-log.ts, rotated at 20 MB).
 * Covers every item and preset, unlike the AI debug log. Never throws.
 */
export function logSearch (item: ParsedItem, record: Record<string, unknown>) {
  if (!(AppConfig<PriceCheckWidget>('price-check')?.searchLog ?? true)) return
  fetch('/fork-log/searches', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ item: describeItem(item), ...record })
  }).catch(() => {})
}

function describeItem (item: ParsedItem) {
  return {
    name: item.info.name,
    baseType: item.uniqueBase?.name,
    category: item.category,
    rarity: item.rarity,
    itemLevel: item.itemLevel,
    areaLevel: item.areaLevel,
    mapTier: item.mapTier,
    text: item.rawText
  }
}
