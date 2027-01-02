/**
 * The DSH host process of a kernel. The app runs this file with its own binary as plain Node (ELECTRON_RUN_AS_NODE), and
 * knows only what docs/KERNEL.md promises. This file prepares the profile and becomes the ordinary `dsh` command
 * line; `argv` holds DSH's arguments. DSH and all plugins are in `node_modules` next to this folder.
 */
import { spawn } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ownAgentsFolder } from './agents-folder.mjs'
import { composeProblems } from './compose.mjs'
import { endWithParent } from './lifetime.mjs'
import { PROFILE, PROFILE_ARGS } from './profile.mjs'
import { runDsh } from './run.mjs'

endWithParent()

const here = realpathSync(dirname(fileURLToPath(import.meta.url)))
const packages = join(dirname(here), 'node_modules')
const template = JSON.parse(readFileSync(join(here, 'profile.json'), 'utf8'))
const { FISHBALL_CHECK: isCheck, FISHBALL_WITHOUT_PLUGINS: withoutPlugins } = process.env
delete process.env.FISHBALL_CHECK
delete process.env.FISHBALL_WITHOUT_PLUGINS
const LOCAL_DSH = join(here, 'local-dsh.mjs')

ownAgentsFolder(process.env.DSH_HOME)
process.argv.splice(2, 0, ...PROFILE_ARGS, ...isCheck ? ['--patch', join(here, 'check.patch.yml')] : [])

if (isCheck) {
  // Processes of their own, as DSH ends after it has printed the profile.
  const dumpOf = (script, dshHome) => new Promise((done) => {
    const child = spawn(process.execPath, [script, '--dump-config'], { env: { ...process.env, DSH_HOME: dshHome }, stdio: ['ignore', 'pipe', 'pipe'] })
    const text = { stdout: '', stderr: '' }
    for (const name of ['stdout', 'stderr']) child[name].setEncoding('utf8').on('data', (chunk) => { text[name] += chunk })
    child.once('error', (error) => done({ ...text, code: error.code }))
    child.once('close', (code) => done({ ...text, code }))
  })
  const problemsOf = ({ stdout, stderr, code }) => (code === 0 ? composeProblems(stdout, stderr)
    : [`the profile cannot be composed: ${/^\w*Error\b.*/m.exec(stderr)?.[0] ?? `exit code ${code}`}`])
  const [dump, local] = await Promise.all([dumpOf(fileURLToPath(import.meta.url), process.env.DSH_HOME), dumpOf(LOCAL_DSH, join(process.env.DSH_HOME, 'local-dsh'))])
  const problems = [...problemsOf(dump), ...problemsOf(local).map((problem) => `the local DSH: ${problem}`)]
  if (problems.length > 0) {
    console.error(dump.stderr + local.stderr)
    await new Promise((done) => process.send({ problems }, done))
    process.exit(1)
  }
  // For check-probe.mjs, which DSH loads into this process.
  globalThis[Symbol.for('fishball-check')] = { dump: dump.stdout, plugins: Object.keys(template.dependencies) }
}

// For the plugin fishball-local-dsh, which DSH loads into this process. It starts a second DSH from this kernel.
globalThis[Symbol.for('fishball-local-dsh')] = { entry: LOCAL_DSH }

await runDsh({ packages, dshHome: process.env.DSH_HOME, profile: PROFILE, template, withoutPlugins: withoutPlugins === '1' })
