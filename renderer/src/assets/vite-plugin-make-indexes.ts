import type { Plugin } from 'vite'
import path from 'path'
import { makeIndexFiles } from './make-index-files.mjs'

/** Sent to the overlay after the data indexes were rebuilt (see ./data/index.ts). */
export const DATA_CHANGED_EVENT = 'apt:data-changed'

export function makeIndexFilesPlugin (): Plugin {
  let timeout: NodeJS.Timeout | null = null

  return {
    name: 'make-index-files',
    buildStart () {
      makeIndexFiles()
    },
    configureServer (server) {
      server.watcher.add(path.resolve(__dirname, '../../public/data/**/*.ndjson'))

      function onDataFile (file: string) {
        if (!file.endsWith('.ndjson')) return
        if (timeout) {
          clearTimeout(timeout)
        }
        timeout = setTimeout(() => {
          timeout = null
          try {
            makeIndexFiles()
          } catch (err) {
            // e.g. a typo in a hand-edited *.extra.ndjson; keep the old indexes
            server.config.logger.error(`Could not rebuild *.ndjson index files: ${(err as Error).message}`, { timestamp: true })
            return
          }
          server.config.logger.info('Regenerated all *.ndjson index files.', { timestamp: true })
          // the overlay reloads its item/stat data without a restart
          server.ws.send({ type: 'custom', event: DATA_CHANGED_EVENT })
        }, 100)
      }

      server.watcher.on('change', onDataFile)
      server.watcher.on('add', onDataFile)
    }
  }
}
