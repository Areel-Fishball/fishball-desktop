/**
 * Runs inside the local DSH and answers Fishball over IPC: takes over once what is set up in Fishball's DSH, says whether it has a model that
 * it can use, lets one be chosen, and makes the connector's token that Fishball connects with. Nothing secret is written to a log.
 */
import { setTimeout as sleep } from 'node:timers/promises'
import { createCopy } from './local-dsh-copy.mjs'
import { readTaken, saveTaken } from './local-dsh-taken.mjs'

export const name = 'fishball-local-dsh-bridge'
export const inject = ['dshConnectorTokens', 'credentials', 'settings', 'agentDefaultModel', 'llm', 'loader', 'configEditor', 'pluginManager']

/** The connector keeps one entry for each owner; this is ours, with its name on the connector's page. */
const OWNER = 'fishball-desktop'
const LABEL = 'Fishball'
const PROVIDERS = 'llm-pi-ai'
const DEFAULT_MODEL = 'agent-default-model'
/** The plugin dsh-ntr: the provider of its agents, and what stands between an agent and its model. */
const AGENTS = 'acp'
const OF_AGENT = '@'
/** What may change the answer to "can it work?". */
const MODEL_EVENTS = ['settings/document-updated', 'credentials/reference-updated', 'credentials/record-updated', 'llm/adapters-updated']
const SETTLE_MS = 200
/** A plugin that runs this long after its installation is not the one that ends DSH. */
const PROOF_MS = 1_000
/** Our record in the local DSH's own credentials. */
const TOKEN = 'fishball-local-dsh/token'

export function apply(ctx) {
  // Without a parent, as in the kernel's check.
  if (!process.send) return
  const tokens = ctx.dshConnectorTokens
  const home = process.env.DSH_HOME
  const copies = createCopy(ctx, (message) => console.error(`fishball-local-dsh: ${message}`))
  const agents = () => ctx.get('ntrLlm')?.listAgents() ?? []

  /** All but the plugins, which take their time. They are noted, so that they are not forgotten when this is cut short. */
  async function copy({ logins, plugins, ...rest }) {
    await copies.all({ ...rest, isNew: readTaken(home).isNew })
    saveTaken(home, { logins, left: plugins })
    await tellModel()
  }
  /** From here on nothing is noted: what fails now fails because of the end. */
  let isEnding = false
  const note = (next) => { if (!isEnding) saveTaken(home, { ...readTaken(home), ...next }) }
  /** @param over a plugin that is not tried again */
  function notTrying(over) {
    const { left, trying } = readTaken(home)
    if (trying !== undefined || over !== undefined) note({ left: left.filter((name) => name !== over), trying: undefined })
  }
  // kernel/local-dsh.mjs has switched it off.
  const { trying: ended } = readTaken(home)
  if (ended !== undefined) notTrying(ended)
  async function plugin({ plugin, rows }) {
    try {
      const done = await copies.plugin(plugin, rows, () => note({ trying: plugin.name }))
      // What fails just after its start, as with a port that is taken, ends DSH now.
      if (done.isThere) await sleep(PROOF_MS)
      if (done.isOver) notTrying(plugin.name)
      return done
    } finally { notTrying() }
  }

  /** What can be chosen as the default model: DSH's own models, and the agents of the plugin dsh-ntr with theirs. The connector gives a session to such an agent. */
  async function models() {
    const { provider, model } = ctx.agentDefaultModel.currentSelection()
    const { groups } = await ctx.get('modelController').catalog()
    return {
      chosen: provider && model ? { provider, model } : undefined,
      options: [
        ...groups.filter(({ id }) => id !== AGENTS).flatMap((group) => group.models.map(({ id, name }) => ({ provider: group.id, group: group.name, model: id, name }))),
        ...agents().flatMap(({ id, title, models }) => [{ provider: AGENTS, model: id, name: title }, ...models.map((one) => ({ provider: AGENTS, model: id + OF_AGENT + one.id, name: `${title} · ${one.name}` }))]),
      ],
    }
  }
  async function choose({ provider, model }) {
    if (!(await models()).options.some((one) => one.provider === provider && one.model === model)) throw new Error('there is no such model')
    await ctx.settings.replace(DEFAULT_MODEL, { provider, model })
    await tellModel()
  }

  async function modelState() {
    const { provider, model } = ctx.agentDefaultModel.currentSelection()
    if (provider === AGENTS) return agents().some(({ id }) => id === model.split(OF_AGENT)[0]) ? 'ok' : 'none'
    if (!provider || !model || !ctx.llm.listProviders().some(({ id }) => id === provider)) return 'none'
    const keyName = ctx.settings.describe().find(({ ns }) => ns === PROVIDERS)?.value.providers?.[provider]?.apiKeyEnv
    if (keyName !== undefined) return (await ctx.credentials.resolve(keyName)) === undefined ? 'none' : 'ok'
    // One without a key may need none, unless Fishball had signed in to it.
    if (!readTaken(home).logins.includes(provider)) return 'ok'
    return (await ctx.credentials.listRecords()).some(({ key }) => key === `${PROVIDERS}/${provider}`) ? 'ok' : 'login'
  }
  async function tellModel() {
    const model = await modelState()
    if (process.connected) process.send({ op: 'model', model })
  }

  async function state() {
    // Until all of DSH runs, its settings cannot be written.
    await ctx.loader.await()
    await tellModel()
    const { isWhole, left } = readTaken(home)
    return { isWhole, left, ended }
  }

  /**
   * The token that Fishball connects with. Its entry stays the same one, as the sessions belong to it. The value is a new one when the
   * old one is lost, and with `renew`, when it may be in other hands: that one ends then. The entry is new only when the user has deleted it
   * on the connector's page.
   */
  async function pair({ renew }) {
    const kept = (await ctx.credentials.readRecord(TOKEN))?.payload
    const { ok, code, entryKey, value } = await tokens.open(OWNER, { label: LABEL, entryKey: kept?.entryKey, values: kept && !renew ? [kept.value] : [], create: true })
    // Switched off on the connector's page. That is the user's to undo.
    if (code === 'entry-disabled') return { isOff: true }
    if (!ok) throw Object.assign(new Error('the connector gave no token'), { code })
    if (value === kept?.value) return { value, isNew: false }
    await ctx.credentials.modifyRecord(TOKEN, async () => ({ kind: 'grant', payload: { entryKey, value } }))
    return { value, isNew: true }
  }

  const work = { state, copy, plugin, models, choose, pair }
  const onMessage = (message) => {
    const run = work[message?.op]
    if (run === undefined) return
    run(message).then((value) => process.send({ re: message.id, ok: true, value: value ?? {} }),
      (error) => process.send({ re: message.id, ok: false, code: error.code, message: String(error.message) }))
  }
  process.on('message', onMessage)
  ctx.effect(() => () => process.off('message', onMessage))
  // An end that was asked for, or that comes with Fishball's (kernel/lifetime.mjs), is not the plugin's doing.
  const onStop = () => { notTrying(); isEnding = true }
  process.on('SIGTERM', onStop)
  ctx.effect(() => () => process.off('SIGTERM', onStop))
  let settling
  for (const event of MODEL_EVENTS) {
    ctx.on(event, () => {
      clearTimeout(settling)
      settling = setTimeout(() => { tellModel().catch((error) => console.error(`fishball-local-dsh: its model could not be read: ${error.message}`)) }, SETTLE_MS)
    })
  }
  ctx.effect(() => () => clearTimeout(settling))
  process.send({ op: 'up' })
}
