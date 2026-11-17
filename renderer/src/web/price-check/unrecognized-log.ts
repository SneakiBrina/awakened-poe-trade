import { AppConfig } from '@/web/Config'
import type { PriceCheckWidget } from '@/web/overlay/interfaces'
import { lastParseException, type ParsedItem } from '@/parser'

// Records items and mod lines APT could not recognize into
// apt-data/unrecognized.json (deduplicated by main/src/host-files/fork-log.ts),
// as a to-do list for filling gaps in the item/stat data by hand.

/** An item the parser rejected (e.g. 'item.unknown', 'item.parse_error'). */
export function logUnrecognizedItem (error: string, rawText: string) {
  const header = describeHeader(rawText)
  send({
    kind: 'item',
    key: `item|${error}|${header.itemClass}|${header.identity}`,
    error,
    // the code-level cause of a parse error (e.g. a data entry missing a field)
    exception: (error === 'item.parse_error') ? lastParseException : undefined,
    itemClass: header.itemClass,
    rarity: header.rarity,
    names: header.names,
    example: rawText
  })
}

/** Mod lines on a recognized item that matched no known stat. */
export function logUnrecognizedMods (item: ParsedItem) {
  for (const mod of item.unknownModifiers) {
    // numbers (and Ctrl+Alt+C roll ranges) differ per item; the wording identifies the stat
    const pattern = mod.text
      .replace(/\([+-]?\d[^)]*\)/g, '')
      .replace(/[+-]?\d+(\.\d+)?/g, '#')
    send({
      kind: 'mod',
      key: `mod|${mod.type}|${pattern}`,
      modType: mod.type,
      pattern,
      text: mod.text,
      itemClass: describeHeader(item.rawText).itemClass,
      base: item.info.refName,
      example: item.rawText
    })
  }
}

function describeHeader (rawText: string) {
  const lines = rawText.split(/\r?\n/)
  const itemClass = lines.find(l => l.startsWith('Item Class: '))?.slice('Item Class: '.length) ?? ''
  const rarity = lines.find(l => l.startsWith('Rarity: '))?.slice('Rarity: '.length) ?? ''
  // names follow the rarity line, or the item class line on items without one (viscera)
  let headerIdx = lines.findIndex(l => l.startsWith('Rarity: '))
  if (headerIdx < 0) headerIdx = lines.findIndex(l => l.startsWith('Item Class: '))
  const names: string[] = []
  if (headerIdx >= 0) {
    for (let i = headerIdx + 1; i < lines.length && lines[i] !== '--------'; i++) {
      if (lines[i].trim()) names.push(lines[i].trim())
    }
  }
  // rare names are random; the base type (last name line) identifies the item
  const identity = (rarity === 'Rare') ? (names[names.length - 1] ?? '') : names.join(' / ')
  return { itemClass, rarity, names, identity }
}

function send (record: Record<string, unknown>) {
  if (!(AppConfig<PriceCheckWidget>('price-check')?.logUnrecognized ?? true)) return
  fetch('/fork-log/unrecognized', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(record)
  }).catch(() => {})
}
