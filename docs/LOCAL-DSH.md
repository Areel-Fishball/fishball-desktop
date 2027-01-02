# The local DSH

A second, complete DSH on the user's computer that does Fishball's coding work. It is off until the user installs it with one click, in the first-run guide or in Settings >
Local DSH. It takes about 350 MB of memory while it runs. Fishball reaches it like any other DSH, through `dsh-agent-connector`.

**Installing downloads nothing.** Its program is the kernel that Fishball runs on already, so it also works without a network, and a new kernel updates both at once.

| File | What it does |
|---|---|
| `kernel/local-dsh.mjs`, `.json`, `.patch.yml` | Start it, with a profile of its own (`local`): DSH's base, its web page and the connector |
| `kernel/local-dsh-bridge.mjs` | Runs inside it. Takes the copy of Fishball's models once, sets the connector up and makes the token, over IPC |
| `packages/local-dsh` | Runs in Fishball: installs, starts, connects, stops and removes it, and has the settings page |
| `kernel/lifetime.mjs` | Ends it with Fishball, however Fishball ends |

## Its steps

1. `prepare`: 200 MB must be free. `<DSH_HOME>/local-dsh.json` is written before anything else, so an installation that is cut short goes on at the next start.
2. `start`: `kernel/local-dsh.mjs` with the home `<DSH_HOME>/local-dsh`, on 127.0.0.1 and a fixed port between 20000 and 29999.
3. `pair`: a new one first gets a copy of Fishball's models, see below. Then it asks the connector for a token (`dshConnectorTokens.open`), always for the same entry, as the connector ties sessions to that. The token is the same one too, until it is lost or the address is a new one.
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

## Its models

They are its own. `readModels` in `host/models.ts` reads Fishball's providers, the keys that they name and the default model, and the bridge writes them into the local DSH **once**, when it is new
(`fishball-models.json` in its profile says that this is done). From then on nothing goes from one to the other, in either direction: turning it off and on, a restart and an update keep its own
settings, and a key that is deleted in Fishball stays in the local DSH. Removing and installing it copies again.

They are written through DSH's own settings, not into `local-dsh.patch.yml`: DSH refuses to save a setting that such a file holds ("overridden").

Account logins are not copied, because two programs that renew the same login lock each other out. Without a model that it can use, the installation still finishes, and the guide and the
settings say so and open its page, where Settings > Models has it.

## External agents

Fishball can install the plugin `dsh-ntr` in it ("Install DSH-NTR", in the guide or in Settings > Fishball > Connections), which runs Codex, Claude Code and others as sessions of
this DSH. The plugin is then one of the local DSH's own: a new kernel or app leaves it, its settings and its agents alone.

- **Its version follows the kernel's DSH.** The connector knows one tested version for each DSH. When a new kernel finds an older one, `#agentsFollow` in `host/local-dsh.ts` brings it
  to the tested one, at the start and before any work runs. One that is not installed stays so.
- **Its list of agents is its own**, `<DSH_HOME>/local-dsh/dsh-ntr` (`DSH_NTR_STATE_DIR`), because the plugin keeps one file for the whole computer, and of two DSHs that run at
  once the one that writes last wins: the other's agents and sessions are gone after its next start. Fishball's own DSH has one for the same reason, `<DSH_HOME>/dsh-ntr`. Each gets a copy of
  the list that is there when it has none: Fishball's DSH of the user's in `~/.dsh/dsh-ntr`, the local one of that of Fishball's DSH (`kernel/agents-folder.mjs`).

## Its sign-in page

The connector shows a sign-in page for approvals on port 47615, which belongs to the user's own DSH. A new local DSH is set to port 0, which means any free one.

## The routes

`GET /api/fishball-local-dsh` answers the state, and `POST …/install|start|stop|restart|move|remove|open` are the buttons (`packages/local-dsh/src/contract.ts`). fishball-core's guide uses
them. Where there is no such route, as in a DSH that was started by hand, it shows nothing. They need the login, as all of DSH's routes.

## Known limits

- A program that takes the port in the instant after the local DSH has ended, while Fishball does not know that yet, can still get one request. That token is only good for the local DSH.
- Windows has no SIGTERM, so there it gets the message `fishball-stop`, and `taskkill` after 8 s.

## Tests

```bash
npm run test:local-dsh   # real host, DSH and connector with a stand-in model; about 8 minutes
xvfb-run -a node test/local-dsh/guide.mjs node_modules/electron/dist <pictures>  # the whole way in the real app; needs package:kernel
```
