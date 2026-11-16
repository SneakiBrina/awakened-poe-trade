// @ts-check
// Adds bulk-exchange items (currency, fragments, cards, ...) that APT's data is
// missing to public/data/<lang>/items.extra.ndjson, using the official trade
// site's bulk-exchange list. Safe to rerun each league: existing extra entries
// (including hand-written ones) are kept, only missing items are appended.
//
//   node scripts/fill-extra-from-trade.mjs            # dry run, English
//   node scripts/fill-extra-from-trade.mjs --write    # write en/items.extra.ndjson
//
// Only English is supported: the trade site's names are English, and other
// languages need translated names.

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = path.join(__dirname, '../public/data/en')
const WRITE = process.argv.includes('--write')

// Groups APT handles generically (maps, heist, sanctum) or doesn't support (legacy, beasts).
const SKIP_GROUPS = new Set(['MapKey', 'MapsSpecial', 'MapsUnique', 'Heist', 'Sanctum', 'Legacy', 'Beasts', 'Misc'])
const IMAGE_HOST = 'https://web.poecdn.com'

/** @param {string} file */
function readNdjson (file) {
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf-8').split(/\r?\n/).filter(l => l.trim()).map(l => JSON.parse(l))
}

const res = await fetch('https://www.pathofexile.com/api/trade/data/static', {
  headers: { 'User-Agent': 'apt-fork-data-fill/0.1', Accept: 'application/json' }
})
if (!res.ok) {
  console.error(`Trade API answered ${res.status}`)
  process.exit(1)
}
/** @type {{ result: Array<{ id: string, label: string | null, entries: Array<{ id: string, text: string, image?: string }> }> }} */
const tradeStatic = await res.json()

const upstream = readNdjson(path.join(DATA_DIR, 'items.ndjson'))
const extraPath = path.join(DATA_DIR, 'items.extra.ndjson')
const extra = readNdjson(extraPath)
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

for (const { group, entry } of added) console.log(`${group.padEnd(32)} ${entry.namespace.padEnd(16)} ${entry.name}`)
console.log(`\n${added.length} missing item(s) ${WRITE ? 'added to' : 'would be added to'} ${path.relative(process.cwd(), extraPath)}`)

if (WRITE && added.length) {
  const lines = [...extra, ...added.map(a => a.entry)].map(e => JSON.stringify(e))
  fs.writeFileSync(extraPath, lines.join('\n') + '\n')
}
if (!WRITE) console.log('(dry run, use --write to save)')
