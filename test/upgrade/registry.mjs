/**
 * An npm registry on this computer with newer kernels and cores. Each is the package from `npm run package:kernel`, or the fishball-core of this
 * checkout, under a new version, and some are broken on purpose. What they need besides comes from npm, and is kept for the next run.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CORE } from '../../apps/desktop/src/versions.mjs'
import { changedCore, changedKernel, kernelRegistry, packedCore, pinnedCore, pinnedId, pinnedKernel } from '../../scripts/lib/kernel-registry.mjs'

/** The kernel of this checkout with its core. */
export const OLD = { id: pinnedId(), core: pinnedCore(), kernel: pinnedKernel() }

/** Code at the top of fishball-core's main module, so it runs when the host starts: this version ends as long as the user's plugins are there. */
const breaksWithPlugins = `
if (!process.env.HOME.includes('fishball-check-') && !process.argv.some((argument) => argument.endsWith('without-plugins.patch.yml'))) process.exit(7)
`
const edit = (path, change) => (folder) => { const file = join(folder, path); writeFileSync(file, change(readFileSync(file, 'utf8'))) }
const inManifest = (path, change) => edit(path, (text) => { const manifest = JSON.parse(text); change(manifest); return JSON.stringify(manifest) })
/** By name: what is new on npm. A kernel, a core, or both. */
const OFFERS = {
  core: { core: ['2.0.0'] },
  kernel: { kernel: ['2.0.0'] },
  breaksWithPlugins: { kernel: ['2.0.0'], core: ['2.0.1', { edit: edit('src/main/index.js', (code) => breaksWithPlugins + code) }] },
  computerUse: { core: ['2.0.2', { edit: edit('cordis.patch.yml', (text) => `${text}\n- insert:\n    - { id: synthetic-renamed, name: '@deepseek-ai/dsh-cua' }\n`) }] },
  damaged: { core: ['2.0.3', { dist: { integrity: `sha512-${Buffer.alloc(64, 7).toString('base64')}` } }] },
  // DSH leaves out a part that does not say it fits.
  missingPart: { core: ['2.0.4', { edit: inManifest('node_modules/fishball-taskboard/package.json', (manifest) => { manifest.engines.dsh = '>=99' }) }] },
  needsNewerApp: { kernel: ['3.0.0', { edit: inManifest('package.json', (manifest) => { manifest.engines['fishball-desktop'] = '99' }) }] },
}

/** Packs everything once. Each `serve()` is a registry of its own, with its own `latest` and its own troubles. */
export function packRegistry() {
  const { kernel: oldKernel, core: oldCore } = OLD
  const core = packedCore()
  // Cores of a new major, so the kernel here is made to know them.
  const knowing = (version, change = () => {}) => changedKernel(oldKernel, version, (folder) => { inManifest('package.json', (manifest) => { manifest.engines[CORE] = '>=1' })(folder); change(folder) })
  const first = { [oldKernel]: knowing(oldKernel) }
  const made = Object.fromEntries(Object.entries(OFFERS).map(([name, offer]) => [name, {
    kernels: offer.kernel && { [offer.kernel[0]]: { ...knowing(offer.kernel[0], offer.kernel[1]?.edit), dist: offer.kernel[1]?.dist } },
    cores: offer.core && { [offer.core[0]]: { ...changedCore(offer.core[0], offer.core[1]?.edit), dist: offer.core[1]?.dist } },
  }]))
  const registries = []
  return {
    /** `offer(name)` puts one of these on it as the latest, next to what this checkout has, or without a name only that. */
    async serve() {
      const registry = await kernelRegistry({ kernels: first, cores: { [oldCore]: core } })
      registry.offer = (name) => {
        registry.kernels = { ...first, ...made[name]?.kernels }
        registry.cores = { [oldCore]: core, ...made[name]?.cores }
        registry.latest = Object.keys(registry.kernels).at(-1)
        registry.latestCore = Object.keys(registry.cores).at(-1)
      }
      registries.push(registry)
      return registry
    },
    close() { for (const registry of registries) registry.close() },
  }
}
