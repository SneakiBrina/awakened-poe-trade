import fs from 'fs'
import path from 'path'
import { app } from 'electron'

// AI providers used for filter picks (renderer/src/web/price-check/ai/providers).
// Each API key lives only in the main process and is added by the proxy, so the
// overlay never sees it. Keys come from an environment variable, or else from
// apt-data/ai-keys.json (outside the repo, next to config.json).
export const AI_HOSTS: Record<string, { keyEnvVar: string, authHeader: string }> = {
  'api.anthropic.com': { keyEnvVar: 'ANTHROPIC_API_KEY', authHeader: 'x-api-key' },
  'generativelanguage.googleapis.com': { keyEnvVar: 'GEMINI_API_KEY', authHeader: 'x-goog-api-key' }
}

export function aiDataDir () {
  return path.join(app.getPath('userData'), 'apt-data')
}

function keysFilePath () {
  return path.join(aiDataDir(), 'ai-keys.json')
}

/** Creates an empty ai-keys.json for the player to fill in, if there is none. */
export function ensureKeysFile () {
  const template: Record<string, string> = {}
  for (const { keyEnvVar } of Object.values(AI_HOSTS)) template[keyEnvVar] = ''
  try {
    fs.mkdirSync(aiDataDir(), { recursive: true })
    fs.writeFileSync(keysFilePath(), JSON.stringify(template, null, 2) + '\n', { flag: 'wx' })
  } catch {} // already exists
}

/** Read on every request, so edits to the file apply without a restart. */
export function readApiKey (name: string): string | undefined {
  const fromEnv = process.env[name]?.trim()
  if (fromEnv) return fromEnv

  try {
    const keys = JSON.parse(fs.readFileSync(keysFilePath(), 'utf8')) as Record<string, unknown>
    const value = keys[name]
    return (typeof value === 'string' && value.trim()) ? value.trim() : undefined
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') ensureKeysFile()
    return undefined
  }
}
