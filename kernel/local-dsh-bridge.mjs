/**
 * Runs inside the local DSH and answers Fishball over IPC: copies Fishball's models when it is new, says whether it has one that
 * it can use, and makes the connector's token that Fishball connects with. Nothing secret is written to a log.
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const name = 'fishball-local-dsh-bridge'
export const inject = ['dshConnectorTokens', 'credentials', 'settings', 'agentDefaultModel', 'llm', 'loader']

/** The connector keeps one entry for each owner; this is ours, with its name on the connector's page. */
const OWNER = 'fishball-desktop'
const LABEL = 'Fishball'
/** Written once the copy is complete, so that there is never a second one. Holds which providers Fishball is signed in to, and no secret. */
const COPIED = 'fishball-models.json'
const PROVIDERS = 'llm-pi-ai'
const DEFAULT_MODEL = 'agent-default-model'
const CONNECTOR = 'dsh-connector'
/** What may change the answer to "can it work?". */
const MODEL_EVENTS = ['settings/document-updated', 'credentials/reference-updated', 'credentials/record-updated', 'llm/adapters-updated']
const SETTLE_MS = 200
/** Our record in the local DSH's own credentials. */
const TOKEN = 'fishball-local-dsh/token'

export function apply(ctx) {
  // Without a parent, as in the kernel's check.
  if (!process.send) return
  const tokens = ctx.dshConnectorTokens
  const file = join(process.env.DSH_HOME, COPIED)
  const copied = () => { try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return undefined } }

  /** Into its own settings and credentials, as if they had been typed in here, so its pages can change all of it. */
  async function copy({ providers, chosen, refs, records, logins }) {
    // Its sign-in page has one fixed port for every DSH, which belongs to the user's own. 0: any that is free.
    await ctx.settings.mutate(CONNECTOR, [{ op: 'set', path: ['approval', 'port'], value: 0 }])
    // First the keys: a provider that arrives without its key would be asked for its models in vain.
    for (const [ref, value] of Object.entries(refs)) await ctx.credentials.set(ref, value)
    for (const [key, record] of Object.entries(records)) await ctx.credentials.modifyRecord(key, async () => record)
    const refused = []
    // One by one: a provider that DSH no longer accepts must not keep the others out.
    for (const [id, value] of Object.entries(providers)) {
      try { await ctx.settings.mutate(PROVIDERS, [{ op: 'set', path: ['providers', id], value }]) } catch (error) {
        if (['ENOSPC', 'EDQUOT'].includes(error.code)) throw error
        refused.push(id)
      }
    }
    // Blank is "nothing chosen". Without it DSH's own default would stand there, which belongs to a provider that is off.
    await ctx.settings.replace(DEFAULT_MODEL, chosen ?? { provider: '', model: '' })
    writeFileSync(`${file}.tmp`, JSON.stringify({ version: 1, logins }), { mode: 0o600, flush: true })
    renameSync(`${file}.tmp`, file)
    await tellModel()
    return { refused }
  }

  async function modelState() {
    const { provider, model } = ctx.agentDefaultModel.currentSelection()
    if (!provider || !model || !ctx.llm.listProviders().some(({ id }) => id === provider)) return 'none'
    const keyName = ctx.settings.describe().find(({ ns }) => ns === PROVIDERS)?.value.providers?.[provider]?.apiKeyEnv
    if (keyName !== undefined) return (await ctx.credentials.resolve(keyName)) === undefined ? 'none' : 'ok'
    // One without a key may need none, unless Fishball had signed in to it.
    if (!copied()?.logins.includes(provider)) return 'ok'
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
    return { isNew: copied() === undefined }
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

  const work = { state, copy, pair }
  const onMessage = (message) => {
    const run = work[message?.op]
    if (run === undefined) return
    run(message).then((value) => process.send({ re: message.id, ok: true, value: value ?? {} }),
      (error) => process.send({ re: message.id, ok: false, code: error.code, message: String(error.message) }))
  }
  process.on('message', onMessage)
  ctx.effect(() => () => process.off('message', onMessage))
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
