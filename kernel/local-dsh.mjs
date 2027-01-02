/**
 * The local DSH: a second, complete DSH from the same kernel, with a home, a profile and a page of its own. Fishball hands
 * work to it through the connector, as to any DSH. The plugin fishball-local-dsh starts this file; docs/LOCAL-DSH.md.
 */
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { localAgentsFolder } from './agents-folder.mjs'
import { endWithParent } from './lifetime.mjs'
import { readTaken } from './local-dsh-taken.mjs'
import { runDsh } from './run.mjs'

const PROFILE = 'local'

endWithParent()

const here = realpathSync(dirname(fileURLToPath(import.meta.url)))
const { isWhole, trying } = readTaken(process.env.DSH_HOME)
localAgentsFolder(process.env.DSH_HOME, { take: !isWhole })
process.argv.splice(2, 0, '--profile', PROFILE, '--patch', join(here, 'local-dsh.patch.yml'))
await runDsh({
  packages: join(dirname(here), 'node_modules'),
  dshHome: process.env.DSH_HOME,
  profile: PROFILE,
  template: JSON.parse(readFileSync(join(here, 'local-dsh.json'), 'utf8')),
  // Without its connector Fishball could not reach it, and nothing else would say why.
  required: true,
  // It ended this DSH while it was installed, and would do so at each start. It stays there, switched off.
  without: trying === undefined ? [] : [trying],
})
