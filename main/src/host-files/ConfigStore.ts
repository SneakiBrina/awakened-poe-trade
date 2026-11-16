import type { ServerEvents } from '../server'
import { app } from 'electron'
import fs from 'fs/promises'
import path from 'path'

// Dev mode keeps its own copy of the config, so experimenting never touches the
// real config.json but settings still survive a restart.
const IS_DEV = Boolean(process.env.VITE_DEV_SERVER_URL)
const PROD_CFG_PATH = path.join(app.getPath('userData'), 'apt-data', 'config.json')

export class ConfigStore {
  private isTmpFile = false
  private cfgPath = IS_DEV
    ? path.join(app.getPath('userData'), 'apt-data', 'config.dev.json')
    : PROD_CFG_PATH

  constructor (server: ServerEvents) {
    server.onEventAnyClient('CLIENT->MAIN::save-config', (cfg) => {
      this.save(cfg.contents, cfg.isTemporary)
      server.sendEventTo('broadcast', {
        name: 'MAIN->CLIENT::config-changed',
        payload: { contents: cfg.contents }
      })
    })
  }

  async load (): Promise<string | null> {
    let contents: string | null = null
    try {
      contents = await fs.readFile(this.cfgPath, 'utf8')
    } catch {
      if (IS_DEV) {
        // first dev run: start from the real config (read only)
        try {
          contents = await fs.readFile(PROD_CFG_PATH, 'utf8')
        } catch {}
      }
    }
    return contents
  }

  private async save (contents: string, tmp: boolean) {
    if (tmp && !this.isTmpFile) {
      this.cfgPath += '.tmp'
      this.isTmpFile = true
    }
    try {
      await fs.mkdir(path.dirname(this.cfgPath), { recursive: true })
      await fs.writeFile(this.cfgPath, contents)
    } catch {
      app.exit(1)
    }
  }
}
