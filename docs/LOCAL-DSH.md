# The local DSH

A second, complete DSH on the user's computer that does Fishball's coding work. It is off until the user installs it with one click, in the first-run guide or in Settings >
Local DSH. It takes about 350 MB of memory while it runs. Fishball reaches it like any other DSH, through `dsh-agent-connector`.

**Installing downloads nothing.** Its program is the kernel that Fishball runs on already, so it also works without a network, and a new kernel updates both at once.

| File | What it does |
|---|---|
| `kernel/local-dsh.mjs`, `.json`, `.patch.yml` | Start it, with a profile of its own (`local`): DSH's base, its web page and the connector |
| `kernel/local-dsh-bridge.mjs` | Runs inside it. Takes over what is set up in Fishball's DSH once, says which models there are and makes the token, over IPC |
| `kernel/local-dsh-copy.mjs`, `local-dsh-taken.mjs` | Write that copy, and note how far it is |
| `packages/local-dsh` | Runs in Fishball: installs, starts, connects, stops and removes it, and has the settings page |
| `kernel/lifetime.mjs` | Ends it with Fishball, however Fishball ends |

## Its steps

1. `prepare`: 200 MB must be free. `<DSH_HOME>/local-dsh.json` is written before anything else, so an installation that is cut short goes on at the next start.
2. `start`: `kernel/local-dsh.mjs` with the home `<DSH_HOME>/local-dsh`, on 127.0.0.1 and a fixed port between 20000 and 29999.
3. `pair`: a new one first takes over Fishball's settings, see below. Then it asks the connector for a token (`dshConnectorTokens.open`), always for the same entry, as the connector ties sessions to that. The token is the same one too, until it is lost or the address is a new one.
4. `connect`: Fishball's target list gets its address as a managed row, and may dial it from now on.

They run one after the other in one queue, and each can be repeated. Two clicks at once are one start. Both folders lie in Fishball's own home.

| What happens | What the user sees |
|---|---|
| Fishball quits, restarts or is killed | It ends too, within two seconds. It starts with Fishball again, and Fishball tells the task's session that its work was interrupted |
| It ends by itself | "It ended by itself", and one click starts it. It never starts itself again in a loop |
| The disk is too full | It says so. Fishball goes on |
| Another program has its port | "Change Port". Tasks under way lose their session then, because core treats a new address as a new DSH. The token gets a new value |
| Fishball's token is gone or refused | It is given again without a word |
| Its token is switched off on the connector's own page | It says so and stays up, with buttons to open its page and to try again. The connector gives no other one, whoever asks |
| Its state cannot be saved, for example on a full disk | It is stopped and removed all the same. After stopping, the page says that it will start with Fishball again |
| The user takes it out of Fishball's list | The page says that it is not connected. One click adds it again |

## Who may be dialled

While it is off, any program of the same computer can listen on its port. So Fishball must not send the token there:

- Its row in Fishball's target list is managed (`contracts/targets.d.ts` in fishball-core): shut from the start, and shut again whenever its connection goes down. Then core sends nothing
  to its address, and the row says that it is not reachable.
- Only `packages/local-dsh` opens it, for one connection, after its own process has said over IPC that it is up and really listens on its port (`up` in `host/child.ts`).
- When the user changes the row's address by hand, it becomes an ordinary one, and the local DSH gets a row of its own again.
- An ordinary row that has the local DSH's address, because the user changed ours back or added it by hand, is replaced by a managed one at the next start, before any token is written.
- "Change Port" gives the token a new value, as somebody else may have been behind the old address.

It needs a fishball-core with `targets.open`. With 1.4.0 the local DSH is not offered at all.

## What it takes over from Fishball

What the user has set up in Fishball's DSH, except Fishball itself, **once**, when it is new. From then on each has its own, and nothing goes from one to the other: turning it off and on,
a restart and an update keep its settings. Removing and installing it copies again. `readCopy` in `host/copy.ts` reads it, and `kernel/local-dsh-copy.mjs` writes it through DSH's own
settings, credentials and plugin manager. It only adds: what the user has set in the local DSH stays.

| What | Taken over |
|---|---|
| Model providers with their API keys | Yes |
| Default model | Yes. Fishball's external agent becomes the same agent there |
| Plugins from npm, a folder or Git | Yes: the same version, on or off, with their settings. One that is switched off comes without its settings, as DSH does not show them |
| Plugins that come with DSH and are off at first | Those that are on |
| MCP servers, and the settings of DSH's own parts | Yes, except those that Fishball sets for itself, such as the permission mode |
| Stored secrets | Those that a copied setting names, and stored API keys of plugins |
| Skills (`skills`) and `AGENTS.md` in the DSH home | Yes |
| Rows that the user has written into the profile | Those that start there |
| DSH-NTR with its agents, settings and known models | Yes, when it is on. The connector picks its version |
| Account logins, also those of MCP servers | No. Two programs that renew the same login lock each other out |
| Fishball's packages, tokens, connected DSHs, sessions and workspaces, ports | No. They belong to that one DSH |
| What plugins store as their own data | No |

The settings come before `pair`. The plugins come after it is connected, one after another, so none of them keeps it from being used: `copying` in the state says that they are on the way, and
`missing` names those that were not installed. One that failed for want of a network, time or space is tried again at the next start; any other failure is for the user to look at.
With a plugin only the settings of its own rows are written. The others were copied before, and the user may have changed them here since.

A plugin can end the whole DSH, for example when it opens a fixed port that Fishball's DSH has already. So its name is noted before it is installed (`trying`), until it has run for a second. A start that
still finds the note switches that plugin off before DSH runs and names it in `missing`; it stays installed and can be switched on by hand. An end that was asked for, or that comes with Fishball's, removes
the note. After a power cut at that moment a good plugin may be switched off once.

`fishball-models.json` in its home says how far this is (`kernel/local-dsh-taken.mjs`), so a copy that is cut short goes on at the next start. A local DSH from before 1.6.0 had only the models:
it gets the rest once, at its next start.

They are not written into `local-dsh.patch.yml`: DSH refuses to save a setting that such a file holds ("overridden").

## Its default model

Once it is connected, the guide and the settings page offer its models and its external agents (`…/models`). An agent is DSH's default model there with the provider `acp`, and the connector then gives a session
that names neither an agent nor a model to that agent. DSH's own Models page does not offer agents, so they are chosen here.

Without a model that it can use, the installation still finishes, and the guide and the settings say so and open its page, where Settings > Models has it.

## External agents

Fishball can install the plugin `dsh-ntr` in it ("Install DSH-NTR" in Settings > Fishball > Connections), which runs Codex, Claude Code and others as sessions of
this DSH. The guide's first page installs it in Fishball's own DSH, and a new local DSH then takes it over, see above. The plugin is then one of the local DSH's own: a new kernel or app leaves it, its settings and its agents alone.

- **Its version follows the kernel's DSH.** The connector knows one tested version for each DSH. When a new kernel finds an older one, `#agentsFollow` in `host/local-dsh.ts` brings it
  to the tested one, at the start and before any work runs. One that is not installed stays so.
- **Its list of agents is its own**, `<DSH_HOME>/local-dsh/dsh-ntr` (`DSH_NTR_STATE_DIR`), because the plugin keeps one file for the whole computer, and of two DSHs that run at
  once the one that writes last wins: the other's agents and sessions are gone after its next start. Fishball's own DSH has one for the same reason, `<DSH_HOME>/dsh-ntr`. Fishball's DSH
  gets a copy of the user's in `~/.dsh/dsh-ntr` when it has none, and the local one takes over once what it lacks of that of Fishball's DSH (`kernel/agents-folder.mjs`).

## Its sign-in page

The connector shows a sign-in page for approvals on port 47615, which belongs to the user's own DSH. A new local DSH is set to port 0, which means any free one.

## The routes

`GET /api/fishball-local-dsh` answers the state, and `POST …/install|start|stop|restart|move|remove|open` are the buttons (`packages/local-dsh/src/contract.ts`).
`GET …/models` answers what can be its default model, and `POST` with one of them chooses it. fishball-core's guide uses them. Where there is no such route, as in a DSH that was started by hand, the guide asks for an existing DSH to connect instead. They need the login, as all of DSH's routes.

## Known limits

- A copied plugin that ends the local DSH only later than a second after its installation does so at each start, and its page can then not be opened to switch it off. There is no start of the local DSH
  without the user's plugins yet, as Fishball's own DSH has one.
- A program that takes the port in the instant after the local DSH has ended, while Fishball does not know that yet, can still get one request. That token is only good for the local DSH.
- Windows has no SIGTERM, so there it gets the message `fishball-stop`, and `taskkill` after 8 s.

## Tests

```bash
npm run test:local-dsh   # real host, DSH and connector with a stand-in model; about 10 minutes
xvfb-run -a node test/local-dsh/guide.mjs node_modules/electron/dist <pictures>  # the whole way in the real app; needs package:kernel
```
