/** What the local DSH has taken over from Fishball, which happens once. Written as it goes on, so that a copy that is cut short goes on at the next start. */
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const FILE = 'fishball-models.json'
/** 1 is from before 1.6.0 and had only the models. */
const VERSION = 2

/**
 * `isNew`: there was no copy yet. `isWhole`: all but the plugins of `left` is there. `logins`: the providers that Fishball is signed in to with an account.
 * `trying`: the plugin that is being installed. A start that still finds it knows that it ended the DSH. Names only, no secret.
 */
export function readTaken(home) {
  let saved
  try { saved = JSON.parse(readFileSync(join(home, FILE), 'utf8')) } catch { /* there is none */ }
  return { isNew: saved === undefined, isWhole: saved?.version === VERSION, logins: saved?.logins ?? [], left: saved?.left ?? [], ...saved?.trying !== undefined && { trying: saved.trying } }
}

export function saveTaken(home, { logins, left, trying }) {
  const file = join(home, FILE)
  writeFileSync(`${file}.tmp`, JSON.stringify({ version: VERSION, logins, left, trying }), { mode: 0o600, flush: true })
  renameSync(`${file}.tmp`, file)
}
