import type { ParsedItem } from '@/parser'
import type { FilterOrGroup, StatFilter } from '../filters/interfaces'
import { Cache } from '../trade/Cache'
import { AiProviderError, type AiCompletion } from './providers/types'
import type { AiProvider } from './providers'
import { logAiEvent } from './debug-log'

const cache = new Cache()

/** Total time for one pick, retry included; a slower answer isn't worth waiting for. */
const TIME_LIMIT_MS = 20_000
/** Retries for temporary errors (overloaded model, rate limit). */
const MAX_RETRIES = 1
const RETRY_DELAY_MS = 1_500

export interface FilterPick {
  index: number
  min: number | null
  max: number | null
}

export interface FilterPicksResult {
  picks: FilterPick[]
  reason: string
  /** Links later debug-log events (applied, undo, search) to this request. */
  logId: string
}

// Kept byte-identical between requests so providers can cache it.
const SYSTEM_PROMPT = `You are an expert Path of Exile 1 trader helping price a rare item on the official trade site.

You get the item as copied from the game (with mod tiers when available) and a numbered list of candidate search filters that the price-check tool generated for it.

Choose the filters that best find comparable items, so the search results show what this item is actually worth:
- Enable the mods that drive value for this base and item type (for example high-tier life, resistances, key influence or eldritch mods, open affixes when the item is craftable).
- Slot-defining mods are always worth enabling when present at a decent tier: movement speed on boots; attack speed on gloves, rings and quivers; cast speed on rings, amulets and caster weapons; spell or minion gem levels on their slots.
- Leave filler mods off: low tiers, mods that rarely matter for builds, or mods that would only shrink results without changing price.
- Universal mods (life, resistances, energy shield, attributes a build needs) go together with the key mods of one build type; that is the normal search, e.g. life + resistances + attack speed on gloves.
- Only when the item has key mods for two competing build types (hit damage like flat added damage or crit vs damage over time like DoT multiplier; attacks vs spells; minions vs self-cast), decide which build type makes the item most valuable and enable only that type's mods alongside the universal ones. Rare mods for a niche build type (like a high-tier DoT multiplier) often make an item more valuable than common hit-damage mods.
- Base defence filters (armour, evasion, energy shield, ward) only matter when the defences are high for this base, usually from high-tier or multiple defence mods. Leave them off when a low-tier or hybrid mod is the only source.
- Prefer pseudo/total filters over their individual parts when both exist, never both.
- Aim for a search that returns a healthy number of results: usually 2 to 6 filters.
- "min" and "max": use null. The tool's current min is already set a little below the item's value so near-identical items show up. Only give a number when you have a specific reason to change it, and never set "min" above the tool's current min.

Only use indexes from the list. "reason" is one short sentence for the player on what makes this item valuable or not. Only mention mods you enabled; if a notable mod is left off, do not describe it as a source of value.`

const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    picks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          index: { type: 'integer' },
          min: { anyOf: [{ type: 'number' }, { type: 'null' }] },
          max: { anyOf: [{ type: 'number' }, { type: 'null' }] }
        },
        required: ['index', 'min', 'max'],
        additionalProperties: false
      }
    },
    reason: { type: 'string' }
  },
  required: ['picks', 'reason'],
  additionalProperties: false
}

/** Filters the AI may toggle: plain (non-group), visible stat filters. */
export function candidateFilters (stats: FilterOrGroup[]): StatFilter[] {
  return stats.filter((f): f is StatFilter => !f.group && !f.hidden)
}

function describeFilter (filter: StatFilter, index: number): string {
  const parts = [`${index}. [${filter.tag}] ${filter.text}`]
  if (filter.roll) {
    parts.push(`value=${filter.roll.value}`)
    const min = filter.roll.min === '' ? undefined : filter.roll.min
    const max = filter.roll.max === '' ? undefined : filter.roll.max
    if (min != null) parts.push(`min=${min}`)
    if (max != null) parts.push(`max=${max}`)
    if (filter.roll.bounds) parts.push(`range=${filter.roll.bounds.min}..${filter.roll.bounds.max}`)
  }
  if (filter.option) parts.push(`option=${filter.option.value}`)
  parts.push(filter.disabled ? '(off)' : '(on)')
  return parts.join(' ')
}

export async function requestFilterPicks (
  item: ParsedItem,
  filters: StatFilter[],
  provider: AiProvider,
  model: string,
  /** Aborted when the player cancels or checks another item. */
  cancelSignal: AbortSignal
): Promise<FilterPicksResult> {
  const filterList = filters.map(describeFilter).join('\n')
  const cacheKey = `${provider.id}\n${model}\n${item.rawText}\n${filterList}`
  const cached = cache.get<FilterPicksResult>(cacheKey)
  if (cached) return cached

  const logId = crypto.randomUUID()
  const started = performance.now()
  const logBase = {
    event: 'request',
    id: logId,
    provider: provider.id,
    model,
    item: item.rawText,
    filters: filterList
  }

  // One signal for the whole operation (including the retry): fires on
  // cancel or when the overall time limit runs out.
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; controller.abort() }, TIME_LIMIT_MS)
  const onCancel = () => controller.abort()
  if (cancelSignal.aborted) controller.abort()
  cancelSignal.addEventListener('abort', onCancel)

  let completion: AiCompletion | undefined
  let attempts = 0
  try {
    const req = {
      model,
      system: SYSTEM_PROMPT,
      user: `Item:\n${item.rawText}\n\nCandidate filters:\n${filterList}`,
      schema: OUTPUT_SCHEMA,
      signal: controller.signal
    }
    for (;;) {
      attempts += 1
      try {
        completion = await provider.complete(req)
        break
      } catch (err) {
        if (controller.signal.aborted) {
          throw timedOut
            ? new AiProviderError(`No answer within ${TIME_LIMIT_MS / 1000} seconds.`)
            : new AiCancelledError()
        }
        if (attempts > MAX_RETRIES || !(err instanceof AiProviderError) || !err.retryable) throw err
        await sleep(RETRY_DELAY_MS, controller.signal)
        if (controller.signal.aborted) {
          throw timedOut
            ? new AiProviderError(`No answer within ${TIME_LIMIT_MS / 1000} seconds.`)
            : new AiCancelledError()
        }
      }
    }

    let parsed: Omit<FilterPicksResult, 'logId'>
    try {
      parsed = JSON.parse(completion.text) as typeof parsed
    } catch {
      throw new AiProviderError('The model returned an unreadable answer.')
    }
    if (!Array.isArray(parsed.picks)) {
      throw new AiProviderError('The model returned an answer in the wrong format.')
    }

    const validPicks = parsed.picks.filter(p =>
      Number.isInteger(p.index) && p.index >= 0 && p.index < filters.length)
    const result: FilterPicksResult = {
      picks: validPicks,
      reason: typeof parsed.reason === 'string' ? parsed.reason : '',
      logId
    }

    logAiEvent({
      ...logBase,
      ok: true,
      ms: Math.round(performance.now() - started),
      attempts,
      servedModel: completion.servedModel,
      usage: completion.usage,
      answer: completion.text,
      droppedPicks: parsed.picks.length - validPicks.length
    })

    cache.set(cacheKey, result, 300)
    return result
  } catch (err) {
    logAiEvent({
      ...logBase,
      ok: false,
      ms: Math.round(performance.now() - started),
      attempts,
      cancelled: err instanceof AiCancelledError,
      error: describeError(err),
      servedModel: completion?.servedModel,
      usage: completion?.usage,
      answer: completion?.text
    })
    throw err
  } finally {
    clearTimeout(timer)
    cancelSignal.removeEventListener('abort', onCancel)
  }
}

/** Thrown when the player cancelled (or moved on to another item); not an error to show. */
export class AiCancelledError extends Error {
  constructor () { super('Cancelled.') }
}

function sleep (ms: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done)
    function done () {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
  })
}

/** Enabled filters with their search values, for logging what was actually searched. */
export function describeSearch (filters: StatFilter[]) {
  return filters
    .map((f, index) => ({ index, f }))
    .filter(({ f }) => !f.disabled)
    .map(({ index, f }) => ({
      index,
      text: f.text,
      min: f.roll?.min === '' ? undefined : f.roll?.min,
      max: f.roll?.max === '' ? undefined : f.roll?.max
    }))
}

export function describeError (err: unknown): string {
  return (err instanceof AiProviderError || err instanceof AiCancelledError)
    ? err.message
    : `Unexpected error: ${(err as Error).message}`
}

/** Snapshot of the user-editable parts of the filters, for change detection and undo. */
export interface FilterState {
  disabled: boolean
  min: number | '' | undefined
  max: number | '' | undefined
}

export function snapshot (filters: StatFilter[]): FilterState[] {
  return filters.map(f => ({ disabled: f.disabled, min: f.roll?.min, max: f.roll?.max }))
}

export function restore (filters: StatFilter[], state: FilterState[]) {
  filters.forEach((f, i) => {
    f.disabled = state[i].disabled
    if (f.roll) {
      f.roll.min = state[i].min
      f.roll.max = state[i].max
    }
  })
}

export function applyPicks (filters: StatFilter[], picks: FilterPick[]) {
  const byIndex = new Map(picks.map(p => [p.index, p]))
  filters.forEach((f, i) => {
    const pick = byIndex.get(i)
    f.disabled = !pick
    if (pick && f.roll) {
      if (pick.min != null) {
        // Never make the search stricter than the tool's own min (models tend to
        // copy the item's exact value, which hides near-identical items).
        const current = f.roll.min
        const plain = !f.roll.tradeInvert && !f.roll.isNegated
        f.roll.min = (plain && typeof current === 'number') ? Math.min(pick.min, current) : pick.min
      }
      if (pick.max != null) f.roll.max = pick.max
    }
  })
}
