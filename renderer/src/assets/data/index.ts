import fnv1a from '@sindresorhus/fnv1a'
import type { BaseType, DropEntry, Stat, StatOrGroup, StatMatcher, TranslationDict, Patrons } from './interfaces'

export * from './interfaces'

export let ITEM_DROP: DropEntry[]
export let CLIENT_STRINGS: TranslationDict
export let CLIENT_STRINGS_REF: TranslationDict
export let APP_PATRONS: Patrons

export let ITEM_BY_TRANSLATED: (ns: BaseType['namespace'], name: string) => BaseType[] | undefined = () => undefined
export let ITEM_BY_REF: (ns: BaseType['namespace'], name: string) => BaseType[] | undefined = () => undefined
export let ITEMS_ITERATOR: (includes: string, andIncludes?: string[]) => Generator<BaseType> = function * () {}

export let ALTQ_GEM_NAMES: () => Generator<string> = function * () {}
export let REPLICA_UNIQUE_NAMES: () => Generator<string> = function * () {}

export let STAT_BY_MATCH_STR: (name: string) => { matcher: StatMatcher, stat: Stat } | undefined = () => undefined
export let STAT_BY_MATCH_STR_V2: (name: string) => StatOrGroup | undefined = () => undefined
export let STAT_BY_REF_V2: (name: string) => StatOrGroup | undefined = () => undefined
export let STATS_ITERATOR: (includes: string, andIncludes?: string[]) => Generator<Stat> = function * () {}

function dataBinarySearch (data: Uint32Array, value: number, rowOffset: number, rowSize: number) {
  let left = 0
  let right = (data.length / rowSize) - 1
  while (left <= right) {
    const mid = Math.floor((left + right) / 2)
    const midValue = data[(mid * rowSize) + rowOffset]
    if (midValue < value) {
      left = mid + 1
    } else if (midValue > value) {
      right = mid - 1
    } else {
      return mid
    }
  }
  return -1
}

function ndjsonFindLines<T> (ndjson: string) {
  // it's preferable that passed `searchString` has good entropy
  return function * (searchString: string, andIncludes: string[] = []): Generator<{ value: T, start: number }> {
    let start = 0
    while (start !== ndjson.length) {
      const matchPos = ndjson.indexOf(searchString, start)
      if (matchPos === -1) break
      // works for first line too (-1 + 1 = 0)
      start = ndjson.lastIndexOf('\n', matchPos) + 1
      const end = ndjson.indexOf('\n', matchPos)
      const jsonLine = ndjson.slice(start, end)
      if (andIncludes.every(str => jsonLine.includes(str))) {
        yield { value: JSON.parse(jsonLine) as T, start }
      }
      start = end + 1
    }
  }
}

// Appended to data URLs after a dev-mode data reload, so the browser fetches fresh files.
let dataCacheBuster = ''

function dataUrl (file: string) {
  return `${import.meta.env.BASE_URL}data/${file}${dataCacheBuster}`
}

/**
 * Loads `<kind>.extra.ndjson` (fork additions) + `<kind>.ndjson` (upstream) as one
 * text, extra first. Must match `readJoinedNdjson` in ../make-index-files.mjs,
 * because the index files store offsets into this joined text.
 */
async function fetchJoinedNdjson (language: string, kind: 'items' | 'stats') {
  const base = await (await fetch(dataUrl(`${language}/${kind}.ndjson`))).text()
  let extra = ''
  const res = await fetch(dataUrl(`${language}/${kind}.extra.ndjson`))
  // (a dev server may answer a missing file with index.html)
  if (res.ok && !(res.headers.get('content-type') ?? '').includes('text/html')) {
    extra = (await res.text()).replace(/\r\n/g, '\n').split('\n').filter(line => line.trim()).join('\n')
    if (extra) extra += '\n'
  }
  return { ndjson: extra + base, extraLength: extra.length }
}

function itemNamesFromLines (items: Generator<BaseType>) {
  let cached = ''
  return function * (): Generator<string> {
    if (!cached.length) {
      for (const item of items) {
        cached += (item.name + '\n')
      }
    }

    let start = 0
    while (start !== cached.length) {
      const end = cached.indexOf('\n', start)
      yield cached.slice(start, end)
      start = end + 1
    }
  }
}

async function loadItems (language: string) {
  const { ndjson, extraLength } = await fetchJoinedNdjson(language, 'items')
  const INDEX_WIDTH = 2
  const indexNames = new Uint32Array(await (await fetch(dataUrl(`${language}/items-name.index.bin`))).arrayBuffer())
  const indexRefNames = new Uint32Array(await (await fetch(dataUrl(`${language}/items-ref.index.bin`))).arrayBuffer())

  function commonFind (index: Uint32Array, prop: 'name' | 'refName') {
    return function (ns: BaseType['namespace'], name: string): BaseType[] | undefined {
      let start = dataBinarySearch(index, Number(fnv1a(`${ns}::${name}`, { size: 32 })), 0, INDEX_WIDTH)
      if (start === -1) return undefined
      start = index[start * INDEX_WIDTH + 1]
      const out: BaseType[] = []
      while (start !== ndjson.length) {
        const end = ndjson.indexOf('\n', start)
        const record = JSON.parse(ndjson.slice(start, end)) as BaseType
        if (record.namespace === ns && record[prop] === name) {
          out.push(record)
          if (!record.disc && !record.unique) break
        } else { break }
        start = end + 1
      }
      return out
    }
  }

  ITEM_BY_TRANSLATED = commonFind(indexNames, 'name')
  ITEM_BY_REF = commonFind(indexRefNames, 'refName')

  // upstream items that the extra file overrides are skipped in full-text scans
  const extraItems = new Set<string>()
  for (const line of ndjson.slice(0, extraLength).split('\n')) {
    if (!line) continue
    const item = JSON.parse(line) as BaseType
    extraItems.add(`${item.namespace}::${item.refName}`)
  }
  const _ITEMS_ITERATOR = ndjsonFindLines<BaseType>(ndjson)
  ITEMS_ITERATOR = function * (includes, andIncludes) {
    for (const { value, start } of _ITEMS_ITERATOR(includes, andIncludes)) {
      if (start >= extraLength && extraItems.has(`${value.namespace}::${value.refName}`)) continue
      yield value
    }
  }
  ALTQ_GEM_NAMES = itemNamesFromLines(ITEMS_ITERATOR('altQuality":["Anomalous'))
  REPLICA_UNIQUE_NAMES = itemNamesFromLines(ITEMS_ITERATOR('refName":"Replica'))
}

async function loadStats (language: string) {
  const { ndjson, extraLength } = await fetchJoinedNdjson(language, 'stats')
  const INDEX_WIDTH = 2
  const indexRef = new Uint32Array(await (await fetch(dataUrl(`${language}/stats-ref.index.bin`))).arrayBuffer())
  const indexMatcher = new Uint32Array(await (await fetch(dataUrl(`${language}/stats-matcher.index.bin`))).arrayBuffer())

  STAT_BY_REF_V2 = function (ref: string) {
    let start = dataBinarySearch(indexRef, Number(fnv1a(ref, { size: 32 })), 0, INDEX_WIDTH)
    if (start === -1) return undefined
    start = indexRef[start * INDEX_WIDTH + 1]
    const end = ndjson.indexOf('\n', start)
    return JSON.parse(ndjson.slice(start, end))
  }

  STAT_BY_MATCH_STR_V2 = function (matchStr: string) {
    let start = dataBinarySearch(indexMatcher, Number(fnv1a(matchStr, { size: 32 })), 0, INDEX_WIDTH)
    if (start === -1) return undefined
    start = indexMatcher[start * INDEX_WIDTH + 1]
    const end = ndjson.indexOf('\n', start)
    const statOrGroup = JSON.parse(ndjson.slice(start, end)) as StatOrGroup
    const stats = ('stats' in statOrGroup) ? statOrGroup.stats : [statOrGroup]
    if (!stats.some(stat =>
      stat.matchers.some(m => m.string === matchStr || m.advanced === matchStr))
    ) {
      // console.log('fnv1a32 collision')
      return undefined
    }
    return statOrGroup
  }

  STAT_BY_MATCH_STR = function (matchStr: string) {
    const statOrGroup = STAT_BY_MATCH_STR_V2(matchStr)
    if (!statOrGroup) return undefined

    let stat: Stat
    if ('stats' in statOrGroup) {
      const stats = statOrGroup.stats.filter(stat =>
        stat.matchers.some(m => m.string === matchStr || m.advanced === matchStr))
      if (stats.length !== 1) return undefined
      stat = stats[0]
    } else {
      stat = statOrGroup
    }
    const matcher = stat.matchers.find(m =>
      m.string === matchStr || m.advanced === matchStr)!
    return { stat, matcher }
  }

  // upstream stats that the extra file overrides (same ref) are skipped in full-text scans
  const extraRefs = new Set<string>()
  for (const line of ndjson.slice(0, extraLength).split('\n')) {
    if (!line) continue
    const statOrGroup = JSON.parse(line) as StatOrGroup
    for (const stat of ('stats' in statOrGroup) ? statOrGroup.stats : [statOrGroup]) {
      extraRefs.add(stat.ref)
    }
  }
  const _STATS_ITERATOR = ndjsonFindLines<StatOrGroup>(ndjson)

  STATS_ITERATOR = function * (includes, andIncludes) {
    for (const { value: statOrGroup, start } of _STATS_ITERATOR(includes, andIncludes)) {
      const isUpstream = start >= extraLength
      for (const stat of ('stats' in statOrGroup) ? statOrGroup.stats : [statOrGroup]) {
        if (isUpstream && extraRefs.has(stat.ref)) continue
        yield stat
      }
    }
  }
}

export function pseudoStatByRef (ref: string): Stat | undefined {
  const statOrGroup = STAT_BY_REF_V2(ref)
  if (statOrGroup != null && 'stats' in statOrGroup) {
    return statOrGroup.stats.find(stat =>
      stat.ref === ref &&
      'pseudo' in stat.trade.ids)
  }
  return statOrGroup
}

// assertion, to avoid regressions in stats.ndjson
const DELAYED_STAT_VALIDATION = new Set<string>()
// type StatCheck =
//   | 'ref-match' // text will be used for comparison with other stat refs
//   | 'pseudo-find' // text will only be used in `pseudoStatByRef`
export function stat (text: string) {
  DELAYED_STAT_VALIDATION.add(text)
  return text
}

export async function init (lang: string) {
  CLIENT_STRINGS_REF = (await import(/* @vite-ignore */`${import.meta.env.BASE_URL}data/en/client_strings.js`)).default
  ITEM_DROP = await (await fetch(`${import.meta.env.BASE_URL}data/item-drop.json`)).json()
  APP_PATRONS = await (await fetch(`${import.meta.env.BASE_URL}data/patrons.json`)).json()

  await loadForLang(lang)

  for (const text of DELAYED_STAT_VALIDATION) {
    const statOrGroup = STAT_BY_REF_V2(text)
    if (!statOrGroup) {
      throw new Error(`Cannot find stat: ${text}`)
    }
    if (
      'stats' in statOrGroup &&
      // other languages are allowed to have unrelated stats grouped with our `ref`
      lang === 'en' &&
      statOrGroup.stats.some(stat => stat.ref !== text)
    ) {
      // TODO implement `StatCheck` if this causes error later.
      // This check cannot be delegated to ndjson creation time because only
      // a subset of groups need to adhere to it (that are seen in `stat()`).
      throw new Error(`Some stats have different ref text: ${text}`)
    }
  }
  DELAYED_STAT_VALIDATION.clear()
}

let loadedLang: string | undefined

export async function loadForLang (lang: string) {
  CLIENT_STRINGS = (await import(/* @vite-ignore */`${import.meta.env.BASE_URL}data/${lang}/client_strings.js`)).default
  await loadItems(lang)
  await loadStats(lang)
  loadedLang = lang
}

// Dev mode: the Vite plugin (../vite-plugin-make-indexes.ts) rebuilds the indexes
// when a *.ndjson file changes and sends this event, so new or fixed entries apply
// to the next price check without restarting.
if (import.meta.hot) {
  import.meta.hot.on('apt:data-changed', async () => {
    if (!loadedLang) return
    dataCacheBuster = `?v=${Date.now()}`
    try {
      await loadItems(loadedLang)
      await loadStats(loadedLang)
      console.info('[data] Reloaded items and stats after a data file change.')
    } catch (err) {
      console.error('[data] Reloading items and stats failed:', err)
    }
  })
}
