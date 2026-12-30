/** Runs inside a DSH host that is being checked, see host.mjs, and tells the app over IPC what is wrong and what else to look at. */
import { runningProblems } from './compose.mjs'

export const name = 'fishball-check'
export const inject = ['tools']

const ACTIVE = 2 // cordis's FiberState

export function apply(ctx) {
  const answer = (message) => {
    if (message !== 'fishball-check') return
    // A group always counts as active. A disabled one has only rows that are off.
    const rows = [...ctx.loader.entries()].filter((entry) => !entry.options.group).map((entry) => ({
      id: entry.options.id, name: entry.options.name, disabled: Boolean(entry.disabled), active: entry.fiber?.state === ACTIVE,
    }))
    const { dump, plugins } = globalThis[Symbol.for('fishball-check')]
    process.send({
      problems: runningProblems({ rows, tools: [...ctx.tools.names().known] }, plugins, dump),
      // An address that needs the login, and what the page must load.
      route: '/api/local-agents/sessions',
      page: plugins.map((name) => `${name}/client`),
    })
  }
  process.on('message', answer)
  ctx.effect(() => () => process.off('message', answer))
}
