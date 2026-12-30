/** Builds the development profile and runs it. Extra arguments go to DSH, for example `--no-open`. */
import { buildProfile } from './build-profile.mjs'
import { DEFAULT_DSH_HOME, spawnDsh } from './lib/dsh.mjs'

await buildProfile(DEFAULT_DSH_HOME)
const child = spawnDsh({ dshHome: DEFAULT_DSH_HOME, args: ['--host', '127.0.0.1', '--port', '0', ...process.argv.slice(2)], stdio: 'inherit' })
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
child.on('exit', (code) => { process.exitCode = code ?? 1 })
