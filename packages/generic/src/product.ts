/** The names this plugin swaps, on the host and in the browser. */
export const PRODUCT = 'Fishball Desktop'
/** How DSH writes its own name; fishball-core's logo tag spells it "Deepseek Harness". */
export const UPSTREAM = 'DeepSeek Harness'
const UPSTREAM_PATTERN = /deepseek harness/gi

export const rebrand = (text: string): string => text.replace(UPSTREAM_PATTERN, PRODUCT)
