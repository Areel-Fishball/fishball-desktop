/** Makes the kernel package: our plugins inside, DSH and the rest as a list with hashes. fishball-core is a package of its own. See docs/KERNEL.md. */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { CORE, DSH, INTERFACE, KERNEL, lockProblems, NPM } from '../../apps/desktop/src/versions.mjs'
import { isWanted } from '../../apps/desktop/src/installer.mjs'
import { CONNECTOR, copyConnector } from './connector.mjs'
import { ROOT } from './dsh.mjs'
import { versionProblem } from './upstream.mjs'

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))
export const KERNELS = join(ROOT, 'dist/kernel')
export const kernelFile = (version) => join(KERNELS, `${KERNEL}-${version}.tgz`)

/** The systems whose size the package tells, for the download page. */
const SYSTEMS = [{ platform: 'darwin', arch: 'arm64' }, { platform: 'darwin', arch: 'x64' }, { platform: 'win32', arch: 'x64' }, { platform: 'win32', arch: 'arm64' }, { platform: 'linux', arch: 'x64' }]

/** The repository's own lockfile without what is only for development: what the tests have used. npm takes out what DSH does not need. */
export function startLock(lock, dsh) {
  const packages = Object.fromEntries(Object.entries(lock.packages).filter(([path, entry]) => (
    path.startsWith('node_modules/') && !entry.dev && !entry.link && !entry.inBundle && path !== `node_modules/${CORE}` && !path.startsWith(`node_modules/${CORE}/`)
  )))
  return { name: KERNEL, version: '0.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: KERNEL, version: '0.0.0', dependencies: { [DSH]: dsh } }, ...packages } }
}

/** The entries of a package that is inside the kernel package, and of what is inside that one. */
export function bundledEntries(folder, path) {
  const { version, dependencies, optionalDependencies, engines } = readJson(join(folder, path, 'package.json'))
  const inner = join(folder, path, 'node_modules')
  const names = existsSync(inner) ? readdirSync(inner).filter((name) => !name.startsWith('.')).flatMap((name) => (name.startsWith('@') ? readdirSync(join(inner, name)).map((item) => `${name}/${item}`) : [name])) : []
  return { [path]: { version, inBundle: true, ...dependencies && { dependencies }, ...optionalDependencies && { optionalDependencies }, ...engines && { engines } },
    ...Object.assign({}, ...names.map((name) => bundledEntries(folder, `${path}/node_modules/${name}`))) }
}

async function inParallel(items, count, work) {
  const queue = [...items]
  await Promise.all(Array.from({ length: count }, async () => { for (let item; (item = queue.shift()) !== undefined;) await work(item) }))
}

/** Bytes to download and to keep, for each package. npm knows both. */
async function sizesOf(lock) {
  const sizes = new Map()
  const packages = Object.entries(lock.packages).filter(([, entry]) => entry.resolved)
  await inParallel(packages, 24, async ([path, { resolved, version }]) => {
    const name = path.split('node_modules/').at(-1)
    const ask = async (url, options) => {
      for (let tries = 1; ; tries++) {
        try { const response = await fetch(url, { signal: AbortSignal.timeout(30_000), ...options }); if (!response.ok) throw new Error(`${response.status} for ${url}`); return response } catch (error) { if (tries === 4) throw error }
      }
    }
    // npm leaves out the length when it is only asked for the head.
    const [file, manifest] = await Promise.all([ask(resolved, { headers: { range: 'bytes=0-0' } }), ask(`${NPM}${name.replace('/', '%2f')}/${version}`).then((response) => response.json())])
    const download = Number(file.headers.get('content-range')?.split('/')[1])
    if (!download) throw new Error(`npm does not say how large ${resolved} is`)
    sizes.set(path, { download, installed: manifest.dist.unpackedSize ?? download * 4 })
  })
  return Object.fromEntries(SYSTEMS.map((system) => {
    const total = { download: 0, installed: 0 }
    // A package that is there twice is downloaded once.
    const seen = new Set()
    for (const [path, entry] of Object.entries(lock.packages)) {
      if (!sizes.has(path) || !isWanted(entry, system)) continue
      total.installed += sizes.get(path).installed
      if (!seen.has(entry.integrity)) total.download += sizes.get(path).download
      seen.add(entry.integrity)
    }
    return [`${system.platform}-${system.arch}`, total]
  }))
}

/**
 * Puts the kernel together in a folder.
 * @param {string} folder new and empty
 * @param {string} version
 */
export async function makeKernel(folder, version, { npm = process.env.npm_execpath, log = () => {} } = {}) {
  const profile = readJson(join(ROOT, 'kernel/profile.json'))
  const root = readJson(join(ROOT, 'package.json'))
  const pinned = readJson(join(ROOT, 'versions.json'))
  const dsh = pinned[DSH]
  const installed = (name) => readJson(join(ROOT, 'node_modules', name, 'package.json')).version
  const wrong = versionProblem({ core: installed(CORE), connector: installed(CONNECTOR), kernel: version })
  if (wrong) throw new Error(wrong)
  mkdirSync(folder, { recursive: true })

  // First without our own packages, which npm would look for.
  const write = (name, value) => writeFileSync(join(folder, name), JSON.stringify(value, null, 2) + '\n')
  write('package.json', { name: KERNEL, version: '0.0.0', dependencies: { [DSH]: dsh } })
  write('package-lock.json', startLock(readJson(join(ROOT, 'package-lock.json')), dsh))
  const [command, prefix] = npm ? [process.execPath, [npm]] : ['npm', []]
  execFileSync(command, [...prefix, 'install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund', `--registry=${NPM}`], { cwd: folder, stdio: ['ignore', 'ignore', 'pipe'] })
  const lock = readJson(join(folder, 'package-lock.json'))
  const used = readJson(join(ROOT, 'package-lock.json')).packages
  const other = Object.entries(lock.packages).filter(([path, entry]) => path && used[path]?.integrity !== entry.integrity).map(([path]) => path)
  if (other.length > 0) throw new Error(`not what the tests have used: ${other.slice(0, 5).join(', ')}`)

  cpSync(join(ROOT, 'kernel'), join(folder, 'kernel'), { recursive: true })
  cpSync(join(ROOT, 'LICENSE'), join(folder, 'LICENSE'))
  const own = [...Object.keys(profile.dependencies).filter((name) => name !== CORE), ...Object.keys(readJson(join(ROOT, 'kernel/local-dsh.json')).dependencies)]
  for (const name of own) {
    const source = join(ROOT, 'node_modules', name)
    const target = join(folder, 'node_modules', name)
    if (name === CONNECTOR) { copyConnector(target, (item) => `node_modules/${item}` in lock.packages); continue }
    for (const file of ['package.json', ...readJson(join(source, 'package.json')).files]) {
      if (!existsSync(join(source, file))) throw new Error(`${name}/${file} is missing; run npm run build`)
      cpSync(join(source, file), join(target, file), { recursive: true, dereference: true })
    }
  }
  const versions = Object.fromEntries(own.map((name) => [name, readJson(join(folder, 'node_modules', name, 'package.json')).version]))
  const engines = { node: readJson(join(ROOT, 'node_modules', DSH, 'package.json')).engines.node, 'fishball-desktop': String(INTERFACE), [CORE]: `^${installed(CORE)}` }
  const dependencies = { [DSH]: dsh, ...versions }
  Object.assign(lock, { version })
  lock.packages[''] = { name: KERNEL, version, dependencies, bundleDependencies: own, engines }
  for (const name of own) Object.assign(lock.packages, bundledEntries(folder, `node_modules/${name}`))
  const problems = lockProblems(lock)
  if (problems.length > 0) throw new Error(problems.join('\n'))
  writeFileSync(join(folder, 'kernel-lock.json'), JSON.stringify(lock))
  log(`${Object.keys(lock.packages).length - 1} packages in the list`)
  const sizes = await sizesOf(lock)
  write('package.json', {
    name: KERNEL, version, description: 'What the Fishball Desktop app runs beside fishball-core: DSH and the app\'s own plugins. The app installs both by itself.', type: 'module',
    author: root.author, license: root.license, repository: root.repository, engines, dependencies, bundleDependencies: own, fishballDesktop: { sizes },
  })
  return { sizes, dependencies, engines }
}

/** Without what macOS would add of its own. On Linux two packages of the same files are the same file, so that what was tested can be recognized on npm by its hash. */
export function packKernel(folder, file) {
  mkdirSync(join(file, '..'), { recursive: true })
  const names = ['package.json', 'LICENSE', 'kernel-lock.json', 'kernel', 'node_modules']
  const options = process.platform === 'darwin' ? ['--no-mac-metadata', '-s', '|^|package/|'] : ['--transform', 's|^|package/|', '--sort=name', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner']
  execFileSync('tar', ['-czf', file, ...options, '-C', folder, ...names], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  return relative(ROOT, file)
}
