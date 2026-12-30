/**
 * Makes the kernel package for npm, `dist/kernel/fishball-desktop-kernel-<version>.tgz`, installs it with the fishball-core of this
 * checkout as the app would, and checks both. It publishes nothing. Run through `npm run package:kernel`, which builds first. The version is `kernel` in versions.json.
 */
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkKernel } from '../apps/desktop/src/check.mjs'
import { CORE } from '../apps/desktop/src/versions.mjs'
import { ROOT } from './lib/dsh.mjs'
import { kernelFile, makeKernel, packKernel } from './lib/kernel.mjs'
import { installedKernel } from './lib/kernel-registry.mjs'

const { kernel: version } = JSON.parse(readFileSync(join(ROOT, 'versions.json'), 'utf8'))
const file = kernelFile(version)
const folder = mkdtempSync(join(tmpdir(), 'fishball-kernel-'))
try {
  const { sizes, dependencies, engines } = await makeKernel(folder, version, { log: console.log })
  packKernel(folder, file)
  for (const [system, { download, installed }] of Object.entries(sizes)) console.log(`${system}: ${Math.round(download / 1e6)} MB to download, ${Math.round(installed / 1e6)} MB on disk`)
  console.log(Object.entries(dependencies).map((item) => item.join(' ')).join(', '))
  console.log(`goes with ${CORE} ${engines[CORE]}`)
} finally { rmSync(folder, { recursive: true, force: true }) }

await checkKernel({ app: join(ROOT, 'apps/desktop'), folder: await installedKernel(version, { fresh: true, log: console.log }), log: console.log })
const integrity = `sha512-${createHash('sha512').update(readFileSync(file)).digest('base64')}`
console.log(`${file}\n${(statSync(file).size / 1e6).toFixed(1)} MB, ${integrity}`)
