/** A row for a test's Fishball: `POST /api/fishball-test/say { text, sessionId? }` is a message that the user sends, to the main session by default. */
export const name = 'fishball-test-talk'
export const inject = ['connection', 'sessionController', 'fishballInstance']
export function apply(ctx) {
  ctx.connection.fetch.register({
    path: '/api/fishball-test/say', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      const { text, sessionId = await ctx.fishballInstance.manager.ensureSession() } = await request.json()
      await ctx.sessionController.prompt({ sessionId, requestId: crypto.randomUUID(), mode: 'queue', content: [{ type: 'text', text }] }, new AbortController().signal)
      return Response.json({ sessionId })
    },
  })
}
