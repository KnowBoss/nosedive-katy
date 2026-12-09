# [nosedive-katy](kb/01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1.md)

Katy is the pilot's knowledge transfer and orchestration agent, powered by nosedive and backed by a hero repo. This cape
is katy's command surface. Any agent session (Claude Code, Codex, OpenCode, ...) becomes katy by running
`katy:onboard`. In chat mode, the default, it talks with the pilot in the agent session itself, no app needed; in hook
mode it talks only through an app such as brij, over katy's commands. Every command speaks JSON, so agents and apps
read the same shapes.

## Wear it

In the hero, register the repo under the name `katy` (so the actions read `katy:<action>`) and attach it:

```sh
nosedive crud core:repo "Katy, the pilot's orchestration agent" --name katy --meta:remotes.origin https://github.com/KnowBoss/nosedive-katy.git
nosedive pass --attach-cape katy --ref main
```

## Become katy

Install katy's skills, `become-katy` and `braindump`, for every agent you use (Claude Code, Codex, OpenCode, ...) with
the open-source [skills](https://github.com/vercel-labs/skills) CLI:

```sh
npx skills add KnowBoss/nosedive-katy
```

This repo's [`skills/`](skills) folder is their only source. Then start an agent session in a clone of your hero repo
and speak to katy by name ("katy, what's next?", "katy, join brij"), or say "become katy", "start my day" or "I'm at my
desk". The skill checks the folder is a hero clone (else it stops, saying why, and runs nothing), asks before attaching
this cape if the hero doesn't wear it yet, runs `katy:onboard` and does what it says: the playbook, notes for its
harness, the hero's rules and what to run next.

## Commands

Every command prints one line of JSON: `{"ok":true,...}`, or `{"ok":false,"error","code","status"}` with exit code 1.
`code` is stable for programs to branch on: `invalid`, `missing`, `not-connected`, `taken`, `taken-over`, `answered`,
`read`, `no-word`, `no-hero`, `no-app`, `busy` (the log stayed locked: retry), `unknown-command`.

## Modes

- **Chat** (default): katy talks with the pilot in the agent session, with the harness's own prompts and question tools.
  The loop is the session's turns; `katy:wait` refuses.
- **Hook**: katy talks only through an app, over `wait`, `say`, `ask` and `word`. It needs an app running: one that
  writes `.nosedive/local/<app>/serve.json` (`{pid, port, since}`) with a live pid, as brij does. "katy, join brij" is
  `katy:mode <session> hook`; "katy, leave brij" is `katy:mode <session> chat`, said in the app too. A hooked wait that
  finds the app gone switches katy back to chat mode and returns an inbound `mode` item saying so. Messages left in the
  app meanwhile reach the next hook-mode wait, in order, once.

| Command | Who runs it | What it does |
| --- | --- | --- |
| `katy:onboard [--session <id>] [--harness <name>]` | agent | The playbook, the hero, its rules, katy's commands, what waits, and what to run next |
| `katy:connect <session> [--harness <name>] [--mode <mode>] [--take-over]` | agent | Makes the session katy, one at a time, in chat mode (default) or hook mode (`no-app` when no app runs) |
| `katy:mode <session> <mode>` | agent | Switches between chat and hook mode without reconnecting |
| `katy:disconnect <session>` | agent | Ends the connection |
| `katy:wait <session> [--timeout <seconds>]` | agent | Hook mode: waits (110 s by default) and returns the pilot's messages and answers |
| `katy:say <session> <text> [--thread <id>] [--reply-to <id>] [--title <title>]` | agent | Katy tells the pilot something: in a thread, as a reply (acking it), or as a new titled thread |
| `katy:ask <session> <question> <options>... [--thread <id>] [--hint:<n> <hint>]... [--recommended <label>]` | agent | A question with buttons, each option a minted id; marks the thread New |
| `katy:ack <session> <ids>...` | agent | Marks what a wait handed over heard, so it is not delivered again |
| `katy:propose <session> <text> --thread <id>` | agent | A proposal in a thread, for the pilot to approve or decline |
| `katy:close <session> <thread>` | agent | Katy closes a thread it is done with |
| `katy:word <option>` | both | Succeeds only if the pilot chose that option |
| `katy:status` | both | Katy's connection and mode, running apps, the pilot's queue, worktrees, docks |
| `katy:thread [--limit <n>]` | app | The conversation, oldest first, with katy's connection |
| `katy:tell <text> --pilot <user> [--device <id>] [--via <app>] [--thread <id>] [--images <names>] [--command <name>] [--instruction <text>]` | app | The pilot tells katy something, with images and a `/katy:` command; it waits even while katy is disconnected |
| `katy:braindump` | pilot | Queues a local brain refresh for Katy |
| `katy:answer <question> <option> --pilot <user> [--device <id>] [--via <app>]` | app | The pilot's word on a question |
| `katy:withdraw <id>` | app | Takes back a message katy has not heard; once delivered, katy gets a `retract` |
| `katy:close <thread> --pilot <user>` | app | The pilot's Close anyway; katy hears it |
| `katy:reopen <thread> --pilot <user>` | app | Reopens a closed thread; katy hears it |
| `katy:delete <thread> --pilot <user>` | app | Deletes a closed thread: a tombstone, none of its text or images |
| `katy:seen <thread> --pilot <user>` | app | Clears a thread's New mark |
| `katy:close-request <thread> --pilot <user>` | app | Asks katy to close a thread if it is done (checking until katy answers) |
| `katy:find-work <agent> <category> --pilot <user> [--hint] [--effort] [--hero-pr]` | app | Asks katy to find work for an idle agent, in a thread of its own |
| `katy:proposal-approve <thread> --pilot <user>` / `proposal-decline` | app | The pilot's word on katy's proposal in a find-work thread |
| `katy:push-request --pilot <user> [--effort] [--branch]` | app | Asks katy to push the effort's branch |
| `katy:effort-switch <to> --pilot <user> [--from] [--branch]` | app | Asks katy to switch effort (or main) |
| `katy:hire --pilot <user> [--name <first-last>]` / `katy:fire <name> --pilot <user>` | app | Roster changes for katy |
| `katy:approval <approval> <outcome> --command <command>` | app | An approval card's outcome (allow, deny, ask, timeout), so katy can follow up a deny |
| `katy:rpc` | app | All of the above as JSON lines over stdio, with change events |

Katy's presence is `disconnected`, `listening` (in a wait), `busy` (connected and working) or `stale` (not heard from
for 30 minutes).

## Hook mode: what an app sends and katy hears

Each app-side command above queues an item for katy's next hook-mode `wait`, even while no katy is connected, and
`wait` hands them over in order: `message` (with `thread`, `images` as absolute paths, `command`), `answer`, `retract`,
`thread` (closed, reopened, deleted by the pilot), `request` (close, find-work, find-work-approve, find-work-decline,
push), `roster` (hired, fired), `effort` and `approval`. An item is `queued`, then `delivered` (a wait handed it over),
then `heard` once katy acks it (`katy:ack`, or `say --reply-to` for a message, which also marks it `answered`). One
delivered and never acked is handed over again, `redelivered: true`, after katy reconnects. `withdraw` works until a
message is heard. `thread` shows every thread's state (open, resolved, deleted, checking, new) and every item's status.
Writes to the log take a lock (`.nosedive/local/katy/log.lock`); deleting a thread rewrites the log without it.

## Apps: katy over JSON

An app keeps one `nosedive katy:rpc` running in the hero and writes one request per line:

```json
{"id":1,"method":"tell","params":{"text":"start my day","pilot":"dan","via":"bridge"}}
```

Each request gets one line back, `{"id":1,"ok":true,"result":{...}}` or `{"id":1,"ok":false,"error","code","status"}`.
Requests run concurrently. Lines with no `id` are events: `{"event":"ready","hero","katy","commands"}` first, then
`{"event":"changed","katy"}` whenever the conversation or katy's presence may have changed (fetch `thread` then).

```js
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const katy = spawn("nosedive", ["katy:rpc"], { cwd: heroDir, shell: process.platform === "win32" });
const waiting = new Map();
let next = 0;
createInterface({ input: katy.stdout }).on("line", (line) => {
	const message = JSON.parse(line);
	if (message.event === "changed") refresh();
	else if (waiting.has(message.id)) waiting.get(message.id)(message), waiting.delete(message.id);
});
const call = (method, params = {}) => new Promise((resolve) => {
	const id = ++next;
	waiting.set(id, resolve);
	katy.stdin.write(JSON.stringify({ id, method, params }) + "\n");
});
```

Helm does exactly this when the hero wears katy: its toolbar shows katy's icon and chat. Without katy worn, helm runs as
before.

## Where katy keeps things

`.nosedive/local/katy/` in the hero's main checkout (gitignored): `log.jsonl`, the append-only conversation, and
`claim.json`, which session is katy. A session in any worktree of the hero reaches the same katy. The pilot's word is
recorded from the app they use. It does not stand against a program running as the same OS account, which could write
the log itself.

The session holding Katy's claim is the sole writer of the hero's brain, one gitignored file: `.nosedive/local/BRAIN.md`. Run
`nosedive katy:braindump` or ask for a braindump in Katy chat. The command acknowledges the queued request immediately.
Katy reads it on the next wait, rewrites BRAIN.md (folding in an old `.nosedive/local/brain/` folder if there is one), and replies with its path.

Tests: `npm test` (or `nosedive pass --test 01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1`). Typecheck: `npm run typecheck`, which needs a built nosedive-core beside this checkout (`../nosedive-core` or `../core`); in a plain clone, `npm run core-types` first clones KnowBoss/nosedive-core into `../nosedive-core` and builds it (it leaves an existing one alone). CI (`.github/workflows/ci.yml`) runs `npm ci`, `npm run core-types`, `npm test` and `npm run typecheck`.
