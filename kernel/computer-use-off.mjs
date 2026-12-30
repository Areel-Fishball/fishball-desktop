/**
 * Withdraws DSH's computer-use instructions from conversations that an earlier build started. Loaded by `overlay.patch.yml`.
 * DSH withdraws a plugin's instructions only when the plugin stops while DSH runs. A conversation opened again without the
 * plugin would keep them. An empty section of the same name makes DSH add the notice below, once, and nothing in new ones.
 */
export const name = 'fishball-desktop-computer-use-off'
export const inject = ['systemPrompt']

export function apply(ctx) {
  ctx.systemPrompt.section({
    name: 'computer-use:dsh-cua',
    order: ctx.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE'),
    text: '',
    replacement: 'Computer use is off in this app. The earlier instructions about it (cua) no longer apply.',
  })
}
