// @ts-check
// Adds items that APT's data is missing to public/data/<lang>/items.extra.ndjson,
// using the official trade site's lists:
//  - the bulk-exchange list (/data/static): currency, fragments, cards, ...
//  - the item list (/data/items) for selected league item groups (grafts,
//    viscera, ...) that are traded as normal items, searched by base type.
// Safe to rerun each league: existing extra entries (including hand-written
// ones) are kept, only missing items are appended.
//
//   node scripts/fill-extra-from-trade.mjs            # dry run, English
//   node scripts/fill-extra-from-trade.mjs --write    # write en/items.extra.ndjson
//   node scripts/fill-extra-from-trade.mjs --prune --write
//       # also remove extra items upstream now has (run after updating
//       # upstream data: an extra entry hides upstream's entry for that item)
//
// Only English is supported: the trade site's names are English, and other
// languages need translated names.

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = path.join(__dirname, '../public/data/en')
const WRITE = process.argv.includes('--write')
const PRUNE = process.argv.includes('--prune')

// Groups APT handles generically (maps, heist, sanctum) or doesn't support (legacy, beasts).
const SKIP_GROUPS = new Set(['MapKey', 'MapsSpecial', 'MapsUnique', 'Heist', 'Sanctum', 'Legacy', 'Beasts', 'Misc'])
const IMAGE_HOST = 'https://web.poecdn.com'

// Groups of /data/items to fill, by trade category id. `category` must be an
// ItemCategory (renderer/src/parser/meta.ts) that APT can search with; without
// one, APT searches by exact base type, which is enough for these.
/** @type {Record<string, { category?: string }>} */
const ITEM_GROUPS = {
  graft: { category: 'Graft' },
  viscera: {},
  enshrouded: {},
  wombgift: {}
}

/** @param {string} file */
function readNdjson (file) {
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf-8').split(/\r?\n/).filter(l => l.trim()).map(l => JSON.parse(l))
}

/** @param {string} name */
async function fetchTradeData (name) {
  const res = await fetch(`https://www.pathofexile.com/api/trade/data/${name}`, {
    headers: { 'User-Agent': 'apt-fork-data-fill/0.1', 'Accept': 'application/json' }
  })
  if (!res.ok) {
    console.error(`Trade API answered ${res.status} for /data/${name}`)
    process.exit(1)
  }
  return await res.json()
}

/** @type {{ result: Array<{ id: string, label: string | null, entries: Array<{ id: string, text: string, image?: string }> }> }} */
const tradeStatic = await fetchTradeData('static')
await new Promise(resolve => setTimeout(resolve, 1500)) // be gentle with the API
/** @type {{ result: Array<{ id: string, label: string, entries: Array<{ type: string, name?: string, flags?: { unique?: boolean } }> }> }} */
const tradeItems = await fetchTradeData('items')

const upstream = readNdjson(path.join(DATA_DIR, 'items.ndjson'))
const extraPath = path.join(DATA_DIR, 'items.extra.ndjson')
const upstreamNames = new Set(upstream.map(i => `${i.namespace}::${i.refName}`))
const extraBefore = readNdjson(extraPath)
const pruned = PRUNE ? extraBefore.filter(i => upstreamNames.has(`${i.namespace}::${i.refName}`)) : []
const extra = extraBefore.filter(i => !pruned.includes(i))
const known = [...upstream, ...extra]
const knownNames = new Set(known.map(i => `${i.namespace}::${i.refName}`))
const knownTags = new Set(known.map(i => i.tradeTag).filter(Boolean))
// every card uses the same generic inventory icon
const cardIcon = upstream.find(i => i.namespace === 'DIVINATION_CARD')?.icon ?? ''

const added = []
for (const group of tradeStatic.result) {
  if (SKIP_GROUPS.has(group.id)) continue
  for (const e of group.entries) {
    if (!e.id || !e.text || e.id === 'sep') continue
    const isCard = group.id === 'Cards'
    const namespace = isCard ? 'DIVINATION_CARD' : 'ITEM'
    if (knownNames.has(`${namespace}::${e.text}`) || (!isCard && knownTags.has(e.id))) continue

    const entry = isCard
      ? { name: e.text, refName: e.text, namespace, exchangeable: true, icon: cardIcon }
      : { name: e.text, refName: e.text, namespace, tradeTag: e.id, exchangeable: true, icon: e.image ? IMAGE_HOST + e.image : '' }
    added.push({ group: group.label ?? group.id, entry })
    knownNames.add(`${namespace}::${e.text}`)
  }
}

for (const group of tradeItems.result) {
  const config = ITEM_GROUPS[group.id]
  if (!config) continue
  for (const e of group.entries) {
    if (e.flags?.unique || !e.type) continue // uniques need their base and variants; skip
    if (knownNames.has(`ITEM::${e.type}`)) continue
    /** @type {Record<string, unknown>} */
    const entry = { name: e.type, refName: e.type, namespace: 'ITEM' }
    if (config.category) entry.craftable = { category: config.category }
    entry.icon = '' // not in the trade item list
    added.push({ group: group.label, entry })
    knownNames.add(`ITEM::${e.type}`)
  }
}

for (const { group, entry } of added) console.log(`${group.padEnd(32)} ${entry.namespace.padEnd(16)} ${entry.name}`)
for (const entry of pruned) console.log(`${'(now in upstream)'.padEnd(32)} ${entry.namespace.padEnd(16)} ${entry.name}`)
console.log(`\n${added.length} missing item(s) ${WRITE ? 'added to' : 'would be added to'} ${path.relative(process.cwd(), extraPath)}`)
if (PRUNE) console.log(`${pruned.length} extra item(s) upstream now has ${WRITE ? 'removed' : 'would be removed'}`)

if (WRITE && (added.length || pruned.length)) {
  const lines = [...extra, ...added.map(a => a.entry)].map(e => JSON.stringify(e))
  fs.writeFileSync(extraPath, lines.join('\n') + '\n')
}
if (!WRITE) console.log('(dry run, use --write to save)')
