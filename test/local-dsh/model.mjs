/** A model on this computer that does what a test needs. It needs nothing else of this repository, so test/platform can take it along. */
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'

/** An OpenAI-compatible model. `answer(body, headers)` gives `{ text }` or `{ tool, args }`. */
export async function standInModel(answer) {
  const seen = []
  const server = createServer(async (request, response) => {
    let text = ''
    for await (const chunk of request) text += chunk
    if (!request.url.endsWith('/chat/completions')) { response.writeHead(404); return response.end() }
    const body = JSON.parse(text)
    seen.push({ body, key: request.headers.authorization })
    const said = await answer(body, seen.length)
    if (said.status) { response.writeHead(said.status); return response.end('{}') }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (delta, finish = null) => response.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
    if (said.text) send({ role: 'assistant', content: said.text })
    if (said.tool) send({ role: 'assistant', tool_calls: [{ index: 0, id: `call_${seen.length}_${Date.now()}`, type: 'function', function: { name: said.tool, arguments: JSON.stringify(said.args) } }] })
    send({}, said.tool ? 'tool_calls' : 'stop')
    response.end('data: [DONE]\n\n')
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  return { seen, url: `http://127.0.0.1:${server.address().port}/v1`, close: () => { server.closeAllConnections(); server.close() } }
}

/**
 * A model that does one task the whole way: the main session makes it, the task's session hands it to a DSH that is connected, that DSH
 * writes the file, and the task's session submits it. `hold(role)` can keep an answer back.
 */
export async function workingModel({ folder, file = 'hello.txt', hold = async () => {} }) {
  const said = { main: 0, task: 0, work: 0, other: 0 }
  const results = []
  const model = await standInModel(async (body) => {
    const tools = (body.tools ?? []).map((tool) => tool.function.name)
    const role = tools.includes('taskboard_read_own') ? 'task' : tools.includes('taskboard_add') ? 'main' : tools.includes('write') ? 'work' : 'other'
    const turn = ++said[role]
    const text = JSON.stringify(body.messages)
    const last = body.messages.at(-1)
    if (last.role === 'tool') results.push({ role, text: JSON.stringify(last.content) })
    await hold(role, turn)
    if (role === 'main' && turn === 1) return { tool: 'taskboard_add', args: { tasks: [{ title: 'Make a file', goal: 'A file', criteria: 'It is there', background: 'None', status: 'in_progress' }] } }
    if (role === 'work') return last.role === 'tool' ? { text: 'The file is written.' } : { tool: 'write', args: { file_path: join(folder, file), content: 'made by the local DSH' } }
    if (role === 'task') {
      const taskId = /t_[0-9a-f]{8}-[0-9a-f-]{27}/.exec(text)[0]
      const start = tools.find((name) => name.includes('__session_start_'))
      if (!model.started && start) { model.started = true; return { tool: start, args: { taskId, folder, title: 'Make a file', message: `Write ${file}`, attachments: [] } } }
      const send = tools.find((name) => name.includes('__session_message_'))
      if (text.includes('its DSH stopped or restarted') && !model.resumed && send && !existsSync(join(folder, file))) {
        model.resumed = true
        return { tool: send, args: { taskId, sessionId: /session-[0-9a-f-]{36}/.exec(results.find((one) => one.role === 'task').text)[0], message: 'Go on.', attachments: [] } }
      }
      if (existsSync(join(folder, file)) && !model.submitted && last.role !== 'tool') { model.submitted = true; return { tool: 'taskboard_submit_own', args: { taskId, review: { whatToReview: 'The file', howToVerify: 'Open it' } } } }
    }
    return { text: 'ok' }
  })
  return Object.assign(model, { said, results })
}

/** Fishball's own settings, as its pages would write them. */
export const modelRows = (url, model = 'stand-in') => [
  { id: 'llm-pi-ai', config: { providers: { mine: { displayName: 'Mine', api: 'openai-completions', baseURL: url, apiKeyEnv: 'MINE_KEY', models: [{ id: model, input: ['text'], contextWindow: 128000, maxTokens: 4096 }] } } } },
  { id: 'agent-default-model', config: { provider: 'mine', model } },
]
