// @ts-check
// Fills gaps in APT's stat data from the official trade site's stat list
// (/api/trade/data/stats), into public/data/en/stats.extra.ndjson:
//  - reworded: the trade site knows the stat id, but under wording APT doesn't
//    match (e.g. 3.30 renamed "#% increased Rarity of Items found" to
//    "+#% to Item Rarity"). The new wording is added as an extra matcher to
//    APT's stat, by overriding it in the extra file.
//  - missing: stat ids APT doesn't have at all. A new stat is added, searchable
//    with the trade ids; APT doesn't know if higher is better, so it assumes so.
// Skipped: multi-line stats, option stats, texts with a "(Local)"-style suffix,
// and anything ambiguous (one wording for several stats). Safe to rerun:
// hand-written extra entries are kept and only missing pieces are added.
//
//   node scripts/fill-stats-from-trade.mjs            # dry run, English
//   node scripts/fill-stats-from-trade.mjs --write    # write en/stats.extra.ndjson
//   node scripts/fill-stats-from-trade.mjs --verbose  # list every change
//
// Only English is supported (the trade site's wording is English).

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = path.join(__dirname, '../public/data/en')
const WRITE = process.argv.includes('--write')
const VERBOSE = process.argv.includes('--verbose')

// trade stat groups that are not mod types APT parses from item text
const SKIP_GROUPS = new Set(['pseudo'])
// mod types the parser produces; a new stat with only other ids (sanctum,
// delve, ...) would match a line but have nothing to search with
const NEW_STAT_TYPES = new Set(['explicit', 'implicit', 'fractured', 'crafted', 'enchant', 'scourge', 'imbued'])

/** @param {string} file */
function readNdjson (file) {
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf-8').split(/\r?\n/).filter(l => l.trim()).map(l => JSON.parse(l))
}

/**
 * Trade text -> APT matcher string. The parser replaces rolled numbers,
 * sign included, with '#' ("+19%" -> "#%"), so "+#"/"-#" become "#".
 * @param {string} text
 */
function toMatcher (text) {
  return text.replace(/[+-]#/g, '#')
}

/**
 * Upstream matchers keep the game's zero-width space before skill names; the
 * trade site's text doesn't. Compare without it (APT's stat lookup retries
 * without it, so matchers added here work on the game's text).
 * @param {string} s
 */
const plain = (s) => s.replaceAll('\u200B', '')

const res = await fetch('https://www.pathofexile.com/api/trade/data/stats', {
  headers: { 'User-Agent': 'apt-fork-data-fill/0.1', 'Accept': 'application/json' }
})
if (!res.ok) {
  console.error(`Trade API answered ${res.status} for /data/stats`)
  process.exit(1)
}
/** @type {{ result: Array<{ id: string, label: string, entries: Array<{ id: string, text: string, type: string, option?: unknown }> }> }} */
const tradeStats = await res.json()

const upstream = readNdjson(path.join(DATA_DIR, 'stats.ndjson'))
const extraPath = path.join(DATA_DIR, 'stats.extra.ndjson')
const extra = readNdjson(extraPath)

// effective stats: an extra entry replaces the upstream entry with the same ref.
// Some lines are groups ({ stats: [...] }): one wording resolved to different
// stats by item category (e.g. local vs global "+# to Armour"). Their stats
// count as known, but are never overridden: the extra file would hide the
// whole group's matchers, breaking that resolution.
/** @type {Map<string, any>} */
const byRef = new Map()
/** @type {Set<string>} */
const groupedRefs = new Set()
for (const line of [...upstream, ...extra]) {
  if ('stats' in line) {
    for (const stat of line.stats) { byRef.set(stat.ref, stat); groupedRefs.add(stat.ref) }
  } else {
    byRef.set(line.ref, line)
  }
}

/** "explicit.stat_123" -> "stat_123", shared by a stat's explicit/implicit/... variants @param {string} id */
const statNum = (id) => id.slice(id.indexOf('.') + 1)

/** @type {Map<string, Set<string>>} trade id -> refs */
const refsById = new Map()
/** @type {Map<string, Set<string>>} stat number -> refs */
const refsByNum = new Map()
/** @type {Set<string>} */
const knownMatchers = new Set()
for (const stat of byRef.values()) {
  for (const ids of Object.values(stat.trade?.ids ?? {})) {
    for (const id of /** @type {string[]} */ (ids)) {
      if (!refsById.has(id)) refsById.set(id, new Set())
      refsById.get(id).add(stat.ref)
      if (!refsByNum.has(statNum(id))) refsByNum.set(statNum(id), new Set())
      refsByNum.get(statNum(id)).add(stat.ref)
    }
  }
  for (const m of stat.matchers ?? []) knownMatchers.add(plain(m.string))
}

// proposals keyed by matcher string, so one wording never goes to two stats
/** @type {Map<string, { kind: 'reworded' | 'missing', targets: Set<string>, text: string, ids: Set<string> }>} */
const proposals = new Map()
/** @type {Map<string, Set<string>>} ref -> trade ids to add */
const variantIds = new Map()
let skippedText = 0
for (const group of tradeStats.result) {
  if (SKIP_GROUPS.has(group.id)) continue
  for (const e of group.entries) {
    // ids with '|' are options of one stat (cluster jewel passives), which APT handles itself
    if (e.option || e.id.includes('|') || e.text.includes('\n') || /\)$/.test(e.text)) { skippedText++; continue }
    const matcher = toMatcher(e.text)
    if (knownMatchers.has(matcher)) {
      // known wording, but a mod type APT doesn't list for it (e.g. explicit
      // stats that are implicits on 3.30 viscera): add that variant id
      const refs = refsByNum.get(statNum(e.id))
      if (!refsById.has(e.id) && NEW_STAT_TYPES.has(group.id) && refs?.size === 1) {
        const ref = [...refs][0]
        if (byRef.get(ref).matchers.some(m => plain(m.string) === matcher)) {
          if (!variantIds.has(ref)) variantIds.set(ref, new Set())
          variantIds.get(ref).add(e.id)
        }
      }
      continue
    }

    // an id APT lacks may still be a known stat's variant (e.g. a scourge.
    // version of an explicit stat); stats APT doesn't have at all are grouped
    // by the id's number, so their variants become one stat
    const refs = refsById.get(e.id) ?? refsByNum.get(statNum(e.id))
    if (!refs && !NEW_STAT_TYPES.has(group.id)) continue
    const target = refs ? [...refs] : [`new:${statNum(e.id)}`]
    const p = proposals.get(matcher) ?? { kind: refs ? 'reworded' : 'missing', targets: new Set(), text: e.text, ids: new Set() }
    if (refs) p.kind = 'reworded'
    for (const t of target) p.targets.add(t)
    p.ids.add(e.id)
    proposals.set(matcher, p)
  }
}

/** @type {Map<string, any>} ref -> override entry (copy of the effective stat) */
const overrides = new Map()
/** @type {Map<string, any>} key -> new stat */
const added = new Map()
const ambiguous = []
for (const [matcher, p] of proposals) {
  const targets = [...p.targets]
  if (targets.length !== 1 || (p.kind === 'reworded' && targets[0].startsWith('new:'))) {
    ambiguous.push(`${p.text}  ->  ${targets.join(' | ')}`)
    continue
  }
  if (p.kind === 'reworded') {
    const ref = targets[0]
    if (groupedRefs.has(ref)) { ambiguous.push(`${p.text}  ->  ${ref} (in a group)`); continue }
    const stat = overrides.get(ref) ?? structuredClone(byRef.get(ref))
    stat.matchers.push({ string: matcher })
    // variant ids APT didn't list (searching as that mod type needs them)
    stat.trade ??= { ids: {} }
    for (const id of p.ids) {
      const type = id.slice(0, id.indexOf('.'))
      stat.trade.ids[type] ??= []
      if (!stat.trade.ids[type].includes(id)) stat.trade.ids[type].push(id)
    }
    overrides.set(ref, stat)
    if (VERBOSE) console.log(`reworded  ${ref}  +=  ${matcher}`)
  } else {
    const key = targets[0]
    const stat = added.get(key)
    if (stat) {
      // a second wording of the same new stat
      stat.matchers.push({ string: matcher })
    } else {
      if (byRef.has(p.text)) { ambiguous.push(`${p.text}  ->  ref already used`); continue }
      added.set(key, { ref: p.text, better: 1, matchers: [{ string: matcher }], trade: { ids: {} } })
    }
    const entry = added.get(key)
    for (const id of p.ids) {
      const type = id.slice(0, id.indexOf('.'))
      entry.trade.ids[type] ??= []
      if (!entry.trade.ids[type].includes(id)) entry.trade.ids[type].push(id)
    }
    if (VERBOSE) console.log(`missing   ${p.text}  [${[...p.ids].join(', ')}]`)
  }
}

const reworded = overrides.size
let variantCount = 0
for (const [ref, ids] of variantIds) {
  if (groupedRefs.has(ref)) continue
  const stat = overrides.get(ref) ?? structuredClone(byRef.get(ref))
  stat.trade ??= { ids: {} }
  let changed = false
  for (const id of ids) {
    const type = id.slice(0, id.indexOf('.'))
    stat.trade.ids[type] ??= []
    if (stat.trade.ids[type].includes(id)) continue
    stat.trade.ids[type].push(id)
    changed = true
    variantCount++
    if (VERBOSE) console.log(`variant   ${ref}  +=  ${id}`)
  }
  if (changed) overrides.set(ref, stat)
}

console.log(`\n${reworded} stat(s) ${WRITE ? 'got' : 'would get'} new wording`)
console.log(`${variantCount} missing mod type id(s) ${WRITE ? 'added' : 'would be added'} to known stats`)
console.log(`${added.size} missing stat(s) ${WRITE ? 'added' : 'would be added'}`)
console.log(`${ambiguous.length} ambiguous wording(s) skipped, ${skippedText} multi-line/option/suffixed trade text(s) skipped`)
if (VERBOSE && ambiguous.length) console.log('\nambiguous:\n  ' + ambiguous.join('\n  '))

if (WRITE && (overrides.size || added.size)) {
  const out = extra.map(stat => overrides.get(stat.ref) ?? stat)
  for (const [ref, stat] of overrides) {
    if (!extra.some(s => s.ref === ref)) out.push(stat)
  }
  out.push(...added.values())
  fs.writeFileSync(extraPath, out.map(s => JSON.stringify(s)).join('\n') + '\n')
  console.log(`Wrote ${path.relative(process.cwd(), extraPath)}`)
}
if (!WRITE) console.log('(dry run, use --write to save)')
