// @ts-check

import fnv1a from '@sindresorhus/fnv1a'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

/**
 * Fork-maintained additions live in `<kind>.extra.ndjson` next to upstream's
 * `<kind>.ndjson`. Both are joined into one text (extra first) so index offsets
 * point into the joined text; renderer/src/assets/data/index.ts joins the files
 * exactly the same way at runtime. Entries in the extra file override upstream
 * entries with the same item (namespace + refName) or stat (ref / matcher text).
 * @param {string} lang
 * @param {'items' | 'stats'} kind
 */
function readJoinedNdjson (lang, kind) {
  const dir = path.join(__dirname, '../../public/data', lang)
  const base = fs.readFileSync(path.join(dir, `${kind}.ndjson`), { encoding: 'utf-8' })
  const extraPath = path.join(dir, `${kind}.extra.ndjson`)
  let extra = fs.existsSync(extraPath) ? fs.readFileSync(extraPath, { encoding: 'utf-8' }) : ''
  extra = extra.replace(/\r\n/g, '\n').split('\n').filter(line => line.trim()).join('\n')
  if (extra) extra += '\n'
  const text = extra + base
  const extraLength = extra.length

  /**
   * Parses the line at [start, end) of the joined text, naming the file and
   * line number when it's not valid JSON (typos in hand-edited extra files).
   * @param {number} start
   * @param {number} end
   */
  function parseLine (start, end) {
    try {
      return JSON.parse(text.slice(start, end))
    } catch (err) {
      const inExtra = start < extraLength
      const offset = inExtra ? 0 : extraLength
      const lineNo = text.slice(offset, start).split('\n').length
      const file = `${lang}/${kind}${inExtra ? '.extra' : ''}.ndjson`
      throw new Error(`${file} line ${lineNo}: ${/** @type {Error} */ (err).message}`)
    }
  }
  return { text, extraLength, parseLine }
}

export function makeIndexFiles () {
  const LANGUAGES = ['en', 'ru', 'cmn-Hant', 'ko']
  // Written only after every file parsed, so a bad line never leaves some
  // indexes rebuilt and others stale.
  /** @type {Array<[string, Uint32Array]>} */
  const pendingWrites = []

  for (const lang of LANGUAGES) {
    const lineStarts = {
      /** @type{Array<{ hash: number, start: number }>} */
      statsByRef: [],
      /** @type{Array<{ hash: number, start: number }>} */
      matchers: []
    }

    {
      const { text: ndjson, extraLength, parseLine } = readJoinedNdjson(lang, 'stats')
      // refs / matcher texts defined by the extra file; upstream copies are not indexed
      const extraRefs = new Set()
      const extraMatchers = new Set()
      let start = 0
      while (start !== ndjson.length) {
        const end = ndjson.indexOf('\n', start)
        const isExtra = start < extraLength
        /** @type {import('./data/interfaces').StatOrGroup} */
        const statOrGroup = parseLine(start, end)
        const stats = ('stats' in statOrGroup) ? statOrGroup.stats : [statOrGroup]
        for (const stat of stats) {
          if (isExtra) extraRefs.add(stat.ref)
          if (isExtra || !extraRefs.has(stat.ref)) {
            lineStarts.statsByRef.push({ start, hash: Number(fnv1a(stat.ref, { size: 32 })) })
          }
          for (const matcher of stat.matchers) {
            const matchStr = matcher.advanced || matcher.string
            if (isExtra) extraMatchers.add(matchStr)
            else if (extraMatchers.has(matchStr)) continue
            lineStarts.matchers.push({ start, hash: Number(fnv1a(matchStr, { size: 32 })) })
          }
        }
        start = (end + 1)
      }
    }

    {
      const indexData = new Uint32Array(lineStarts.statsByRef.length * 2)
      lineStarts.statsByRef.sort((a, b) => a.hash - b.hash)
      for (let i = 0; i < lineStarts.statsByRef.length; i += 1) {
        indexData[i * 2 + 0] = lineStarts.statsByRef[i].hash
        indexData[i * 2 + 1] = lineStarts.statsByRef[i].start
      }
      pendingWrites.push([
        path.join(__dirname, '../../public/data', lang, 'stats-ref.index.bin'),
        indexData
      ])
    }

    {
      const indexData = new Uint32Array(lineStarts.matchers.length * 2)
      lineStarts.matchers.sort((a, b) => a.hash - b.hash)
      for (let i = 0; i < lineStarts.matchers.length; i += 1) {
        indexData[i * 2 + 0] = lineStarts.matchers[i].hash
        indexData[i * 2 + 1] = lineStarts.matchers[i].start
      }
      pendingWrites.push([
        path.join(__dirname, '../../public/data', lang, 'stats-matcher.index.bin'),
        indexData
      ])
    }
  }

  for (const lang of LANGUAGES) {
    /** @type{Array<{ hashName: number, hashRefName: number, start: number }>} */
    let lineStarts
    {
      // extra file comes first, and only the first line per item is indexed,
      // so extra entries override upstream ones with the same namespace + refName
      const { text: ndjson, parseLine } = readJoinedNdjson(lang, 'items')
      let start = 0
      /** @type{Map<string, typeof lineStarts[number]>} */
      const startsByName = new Map()
      while (start !== ndjson.length) {
        const end = ndjson.indexOf('\n', start)
        /** @type {import('./data/interfaces').BaseType} */
        const item = parseLine(start, end)
        const key = `${item.namespace}::${item.refName}`
        if (!startsByName.has(key)) {
          startsByName.set(key, {
            hashName: Number(fnv1a(`${item.namespace}::${item.name}`, { size: 32 })),
            hashRefName: Number(fnv1a(`${item.namespace}::${item.refName}`, { size: 32 })),
            start: start
          })
        }
        start = (end + 1)
      }
      lineStarts = Array.from(startsByName.values())
    }

    {
      const indexData = new Uint32Array(lineStarts.length * 2)
      lineStarts.sort((a, b) => a.hashName - b.hashName)
      for (let i = 0; i < lineStarts.length; i += 1) {
        indexData[i * 2 + 0] = lineStarts[i].hashName
        indexData[i * 2 + 1] = lineStarts[i].start
      }
      pendingWrites.push([
        path.join(__dirname, '../../public/data', lang, 'items-name.index.bin'),
        indexData
      ])
    }

    {
      const indexData = new Uint32Array(lineStarts.length * 2)
      lineStarts.sort((a, b) => a.hashRefName - b.hashRefName)
      for (let i = 0; i < lineStarts.length; i += 1) {
        indexData[i * 2 + 0] = lineStarts[i].hashRefName
        indexData[i * 2 + 1] = lineStarts[i].start
      }
      pendingWrites.push([
        path.join(__dirname, '../../public/data', lang, 'items-ref.index.bin'),
        indexData
      ])
    }
  }

  for (const [file, data] of pendingWrites) {
    fs.writeFileSync(file, data)
  }
}

if (fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  makeIndexFiles()
}
