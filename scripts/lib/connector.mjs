/** The connector for the local DSH, `dsh-agent-connector`, as part of the kernel. */
import { cpSync, existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ROOT } from './dsh.mjs'

export const CONNECTOR = 'dsh-agent-connector'
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))
const inside = (folder, name) => join(folder, 'node_modules', name)

/** The folder of `name` as a file in `from` would find it. */
function resolvePackage(name, from) {
  for (let folder = from; ; folder = dirname(folder)) {
    if (existsSync(join(folder, 'node_modules', name, 'package.json'))) return join(folder, 'node_modules', name)
    if (folder === dirname(folder)) throw new Error(`${name} is not installed`)
  }
}

/**
 * Copies the connector with all that it needs and DSH does not bring.
 * @param {string} target its folder in the kernel's `node_modules`
 * @param {(name: string) => boolean} isShared whether DSH's own copy at the top is the one it finds
 */
export function copyConnector(target, isShared) {
  const source = join(ROOT, 'node_modules', CONNECTOR)
  cpSync(source, target, { recursive: true })
  const seen = new Set()
  const visit = (folder) => {
    for (const name of Object.keys(readJson(join(folder, 'package.json')).dependencies ?? {})) {
      const found = resolvePackage(name, folder)
      if (seen.has(found)) continue
      seen.add(found)
      // One inside another package has been copied with it.
      if (found === join(ROOT, 'node_modules', name)) {
        if (isShared(name)) continue
        cpSync(found, inside(target, name), { recursive: true })
      }
      visit(found)
    }
  }
  visit(source)
}
