/**
 * Runs in every host: tells the app whether Fishball can be used, when the app asks. The page also loads without its conversations, for
 * example when DSH cannot read their list. DSH has settled by the time it answers, so what is not there then stays away.
 */
export const name = 'fishball-works'

const ACTIVE = 2 // cordis's FiberState
const CORE = 'fishball-core'

export function apply(ctx) {
  const answer = (message) => {
    if (message !== 'fishball-works') return
    const rows = [...ctx.loader.entries()].filter((entry) => !entry.options.group && !entry.disabled && (entry.options.name === CORE || entry.options.name.startsWith(`${CORE}/`)))
    process.send({
      works: [
        // Everything that opens or lists a conversation goes through it.
        ...ctx.get('sessionController') === undefined ? ['DSH cannot open conversations'] : [],
        ...rows.filter((entry) => entry.fiber?.state !== ACTIVE).map((entry) => `${entry.options.id} did not load`),
      ],
    })
  }
  process.on('message', answer)
  ctx.effect(() => () => process.off('message', answer))
}
