/**
 * For trying the installed app by hand on a real PC while its kernel and fishball-core are not on npm yet. It offers both from this folder on this computer, opens
 * the app with it, and writes how long the first download took, and whether Smart App Control is on, to `result.txt`. It ends with the app.
 * `scripts/bundle-hand-test.mjs` makes the folder. The app itself runs this, as Node.
 */
import { execFileSync, spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { cpus, release, totalmem } from 'node:os'
import { join } from 'node:path'
import { appPaths } from '../../apps/desktop/src/paths.mjs'
import { findRuntime } from '../../apps/desktop/src/runtimes.mjs'
import { pairId } from '../../apps/desktop/src/versions.mjs'
import { kernelRegistry, readPackages } from '../../scripts/lib/kernel-registry.mjs'

const here = import.meta.dirname
const packages = readPackages(here)
const id = pairId(Object.keys(packages.cores)[0], Object.keys(packages.kernels)[0])
const registry = await kernelRegistry(packages)

const lines = []
const say = (line) => { lines.push(line); console.log(line); writeFileSync(join(here, '../../result.txt'), `${lines.join('\r\n')}\r\n`) }
function smartAppControl() {
  try {
    const state = /REG_DWORD\s+0x(\d)/.exec(execFileSync('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\CI\\Policy', '/v', 'VerifiedAndReputablePolicyState'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))?.[1]
    return { 0: '关', 1: '开', 2: '评估中' }[state] ?? '不清楚'
  } catch { return '没有这个功能' }
}
say(`系统：${process.platform} ${release()}，${cpus().length} 线程，内存 ${Math.round(totalmem() / 2 ** 30)} GB`)
if (process.platform === 'win32') say(`智能应用控制：${smartAppControl()}`)

const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env
const paths = appPaths(env)
const isThere = () => Boolean(findRuntime(paths, id))
const started = Date.now()
const seconds = () => Math.round((Date.now() - started) / 1000)
const first = !isThere()
say(first ? '应用已打开，正在第一次下载。这个窗口请先不要关。' : '应用已打开，鱼丸之前已经下载好了。')
const app = spawn(process.execPath, [], { env: { ...env, FISHBALL_REGISTRY: registry.url }, stdio: 'ignore' })
const timer = setInterval(() => { if (first && isThere()) { clearInterval(timer); say(`下载和安装用了 ${seconds()} 秒`) } }, 1000)
app.on('error', (error) => { say(`打不开：${error.message}`); process.exit(1) })
app.on('exit', (code) => { say(`应用在 ${seconds()} 秒后关闭（${code}）`); process.exit(0) })
