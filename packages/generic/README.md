# fishball-generic

Gives DSH the name Fishball Desktop and makes it provider-neutral. It is an ordinary DSH bundle: `cordis.patch.yml`
and `src/index.ts` do the host work, `src/client` the browser work. Remove it from the profile's `dsh.profile.bundles`,
or switch it off on the Plugins page, and everything below returns to DSH's default. Nothing it does is stored.

Checked against DSH 0.4.0-rc.2. Bundle order matters: it must come after `dsh-base` and `dsh-web-app`,
whose rows it patches, and before `fishball-core`, which must be last.

## Rows changed

| Row | Change | Why |
|---|---|---|
| `deepseek-account` | off | DeepSeek account service: sign-in, profile, balance, notices, chat export |
| `deepseek-auth` | off | Picks a DeepSeek key or account for each request. Only rows that are also off need it |
| `ui-settings-account` | off | Account page, sign-in dialog, quota notice, and the "contact us" form |
| `ui-account-notifications` | off | Fetches notices for the DeepSeek account |
| `deepseek-chat-import` | off | Imports chats from chat.deepseek.com |
| `llm-deepseek` | off | DeepSeek API-key provider. With `DEEPSEEK_API_KEY` set, it calls api.deepseek.com to list models |
| `llm-deepseek-account` | off | DeepSeek account provider |
| `agent-default-model` | `provider: ''`, `model: ''` | Was `deepseek-official` / `deepseek-flash`. The row must stay on, because the session and model controllers need it, and both keys are required. Blank means no choice yet |
| `ui-settings-models` | `credentialOnboarding: false` | Stops the "enter a DeepSeek API key" step from opening. It is the row's only key |
| `session-log-deepseek` | off | On by default: adds the session log to official DeepSeek requests |
| `ui-settings-session-log` | off | The switch for that upload |
| `plugin-package-inventory-deepseek` | off | Adds the list of active plugins to DeepSeek requests |
| `deepseek-llm-api-extensions` | off | The registry those two rows write to; nothing else uses it |
| `session-telemetry-otel` | off | Uploads the session to DeepSeek's collector when the user gives feedback |
| `desktop-product-telemetry` | off | Product analytics to DeepSeek's collector. DSH only starts it in a profile named `desktop`; off here whatever the name |
| `product-analytics` | off | Browser half of the same, with the same condition |
| `web-search-deepseek` | off | Web search through a DeepSeek model |
| `web-deepseek-api` | off | DeepSeek Search and Fetch APIs |
| `ui-settings-web-search` | off | Settings for those two APIs, with DeepSeek sign-in for them |
| `ui-brand-official` | off | DeepSeek's logo and the whale on the blank chat page |

Left on deliberately:

- `llm-pi-ai`: the generic providers. Users add one in Settings > Models with their own key. Its catalog
  still lists `deepseek`, as one choice among many.
- `web-fetch-http`: fetches public pages directly, without DeepSeek.
- `otel`: a local library that opens no connection until a telemetry row uses it.

How this was checked: with a synthetic `DEEPSEEK_API_KEY` and all traffic sent through a recording
proxy, loading the page without this bundle contacted `api.deepseek.com`. With it, nothing was contacted.
No model request was sent in that check.

## What the code changes

| Where | How | File |
|---|---|---|
| Name and icon of the served page | The web server's index transform. It drops the web manifest and touch icon, which carry DeepSeek's name and whale, so browsers do not offer to install the page as an app | `src/index-page.ts` |
| "DeepSeek Harness" in DSH's own text, in every language | Wraps the locale service's `lookup`, before values are filled in, so chat content is not touched | `src/client/dictionaries.ts` |
| The Chinese headline of the blank chat page, "探索未至之境", which is DeepSeek's slogan | Replaced by "开始使用 Fishball Desktop" in the same `lookup` | `src/client/dictionaries.ts` |
| "Deepseek Harness" under the Fishball logo | Takes the `sidebar.brand.name` slot above fishball-core and renders fishball-core's own component with that text changed. Its status and click stay | `src/client/Brand.tsx` |
| DSH's whale where no logo is registered | Fills `sidebar.brand.mark` and `conversation.hero.brand.mark` with the fish, below any other entry | `src/client/Brand.tsx` |
| Browser title | DSH has the name compiled in and rewrites it. This is the only DOM observer: it watches `<title>` alone and changes only the product part | `src/client/title.ts` |
| Preview Notice | Takes the notice's place in `settings.onboarding` and completes the step. No acknowledgement is stored, so the notice returns with the plugin off | `src/client/SkipNotice.ts` |

`lookup` is private in DSH and may be renamed. The plugin then logs a warning and leaves the text alone, and the Chinese
browser test fails.

## Tests

`npm test` runs the fast tests. The browser tests need `npm run build` and Google Chrome, or another Chromium build named
in `CHROME_PATH`. `npm run test:browser` runs them with those of everything together; `SCREENSHOTS=<dir>` keeps pictures of the logo.

They run DSH in temporary homes against a mock provider, with the plugin on, off and on again. Two proxies record every
outgoing host and refuse the connection.

## Left as it is

- **"Built on DeepSeek Harness" facts:** licences, package names, and the link to DSH's model guide, which now says
  whose documentation it is. It shows only after a provider fails to save.
- **Plugin descriptions on the Plugins page.** Some optional DSH plugins offer DeepSeek speech. They are not installed.
- **DeepSeek as a choice:** one entry in the generic provider list, and the "DeepSeek" logo style in Fishball settings.
- **"DSH" as a word** in Fishball's own pages, where it means the DSH instances Fishball manages.
- **"Into the Unknown"** and its translations on the blank chat page, except the Chinese one, and the small tail animation while a reply is running.
- **Feedback buttons.** `ui-message-feedback`, `message-feedback` and `command-feedback` are still on. They
  only write to the local session log now, since the upload row is off.
- **Tools inside presets.** `tool-web` is nested in the shipped agent presets, where a row patch cannot
  reach. fishball-core turns those presets off. Without fishball-core, `web_search` is offered but
  fails because no search provider is registered.
- **User-Agent.** The launcher adds `dsh-profile/fishball` to model requests, and DSH names itself there.
- **DSH's remote configuration.** No package in this install provides the `remoteConfig` service, so
  there is no row to turn off. Check again on each DSH upgrade.
- **Other network use, not DeepSeek:** the Plugins page contacts the npm registries.
- **The user's own patch** applies after ours and can turn any of these rows back on. That is intended.
