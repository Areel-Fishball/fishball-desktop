/**
 * Bundles each plugin's host half (ESM) and browser half (DSH's module-loader format) into its `lib`, and npm's installer
 * library, npm and pnpm for the app into `apps/desktop/lib`, each with the licences of what is bundled.
 */
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild'
import { ROOT } from './lib/dsh.mjs'
import { copyTools } from './lib/tools.mjs'

const PLUGINS = [
  { name: 'fishball-generic', dir: 'packages/generic' },
  { name: 'fishball-local-agents', dir: 'packages/local-agents' },
  { name: 'fishball-notifications', dir: 'packages/fishball-notifications' },
  { name: 'fishball-local-dsh', dir: 'packages/local-dsh' },
]
/** DSH supplies its own packages at run time, on the host and in the browser. */
const HOST_EXTERNAL = ['@deepseek-ai/*']
const CLIENT_EXTERNAL = [...HOST_EXTERNAL, 'react', 'react/jsx-runtime', 'react-dom']

/** The licence texts of all packages that esbuild has put into a bundle. */
function licencesOf({ inputs }, folder) {
  const packages = new Set(Object.keys(inputs).map((file) => /^.*node_modules\/(?:@[^/]+\/)?[^/]+/.exec(file)?.[0]).filter(Boolean))
  return [...packages].sort().map((path) => {
    const { name, version, license } = JSON.parse(readFileSync(join(folder, path, 'package.json'), 'utf8'))
    const file = readdirSync(join(folder, path)).find((item) => /^licen[cs]e/i.test(item))
    return `${name}@${version} (${license})\n\n${file ? readFileSync(join(folder, path, file), 'utf8').trim() : ''}\n`
  }).join('\n----\n\n')
}

const plugins = PLUGINS.map(({ name, dir }) => {
  const plugin = join(ROOT, dir)
  rmSync(join(plugin, 'lib'), { recursive: true, force: true })
  const common = { absWorkingDir: plugin, bundle: true, metafile: true, logLevel: 'warning', legalComments: 'none' }
  const halves = [
    build({ ...common, entryPoints: ['src/index.ts'], outfile: 'lib/index.js', platform: 'node', target: 'node24', format: 'esm', external: HOST_EXTERNAL }),
    build({
      ...common,
      entryPoints: ['src/client/index.ts'],
      outfile: 'lib/client.js',
      platform: 'browser',
      target: 'es2022',
      format: 'cjs',
      jsx: 'automatic',
      external: CLIENT_EXTERNAL,
      banner: { js: `window.__ModuleLoader__.load({id:${JSON.stringify(name)},factory:require=>{var module={exports:{}};var exports=module.exports;` },
      footer: { js: 'return module.exports}});' },
    }),
  ]
  return Promise.all(halves).then((results) => {
    const text = licencesOf({ inputs: Object.assign({}, ...results.map(({ metafile }) => metafile.inputs)) }, plugin)
    if (text) writeFileSync(join(plugin, 'lib/LICENSES.txt'), text)
  })
})

const desktop = join(ROOT, 'apps/desktop')
rmSync(join(desktop, 'lib'), { recursive: true, force: true })
const installer = build({
  absWorkingDir: ROOT,
  bundle: true,
  // The app runs no install scripts, so node-gyp is never looked for.
  logOverride: { 'require-resolve-not-external': 'silent' },
  minify: true,
  keepNames: true,
  metafile: true,
  stdin: { contents: `module.exports = { Arborist: require('@npmcli/arborist'), pacote: require('pacote'), cacache: require('cacache') }`, resolveDir: join(ROOT, 'node_modules/@npmcli/arborist') },
  outfile: join(desktop, 'lib/arborist.cjs'),
  platform: 'node',
  target: 'node24',
  format: 'cjs',
}).then(({ metafile }) => writeFileSync(join(desktop, 'lib/arborist.LICENSES.txt'), licencesOf(metafile, ROOT)))

await Promise.all([...plugins, installer])
copyTools(join(ROOT, 'node_modules'), join(desktop, 'lib'))
