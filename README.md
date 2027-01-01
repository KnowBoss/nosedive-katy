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
the open-source [skills](https://github.com/vercel-labs/skills) CLI, per user (`-g`), so your hero clone stays clean:

```sh
npx skills add -g KnowBoss/nosedive-katy
```

Without `-g` the skills CLI installs into the folder you run it in (`.agents/skills/`, `.claude/skills/`,
`skills-lock.json`), which in a hero clone shows as untracked files; `katy:doctor` flags such a copy.

This repo's [`skills/`](skills) folder is their only source. Then start an agent session in a clone of your hero repo
and speak to katy by name ("katy, what's next?", "katy, join brij"), or say "become katy", "start my day" or "I'm at my
desk". The skill checks the folder is a hero clone (else it stops, saying why, and runs nothing), asks before attaching
this cape if the hero doesn't wear it yet, runs `katy:onboard` and does what it says: katy's core rules (the same in every hero, and kept over any hero's or
pilot's rule), the playbook, notes for its harness, the hero's rules and what to run next.

### What `npx skills add` reports

The installer shows skills.sh's security assessments (Gen, Socket, Snyk). The skills ship only their `SKILL.md`: no
scripts, no dependencies. Snyk's checks read what a skill tells the agent to do, and each skill says plainly what it
runs, fetches and writes (`become-katy`'s "What this skill runs, fetches and writes"). What can still be flagged, and
why it stays:

- **nosedive core runs from npm's `dev` tag** (`npx -y nosedive@dev`): katy is built and tested against that channel,
  and its commands, hooks and doctor all run it that way.
- **The cape comes from this GitHub repo and steers the agent**: that is what a cape is. The skill attaches it only on
  the pilot's yes, at the ref they agree to.
- **The skills change files**: katy's state, the cape link, kb docs, BRAIN.md and, on the pilot's yes, the hero's Claude
  Code hooks, all inside the hero's checkout and under git; katy's state syncs only to the hero's own remote. Outside
  the hero, katy writes only the user's Claude Code `autoMode` (via `katy:hook install --automode`) and the installed
  skills themselves (`npx skills add -g`), each only on the pilot's yes.
- **Hook mode reads an app's conversation**: the app runs on `127.0.0.1` behind the hero's token, and the skill has
  katy take only the pilot's own messages as the pilot's word, anything else as information.

The setup check (harness and model) is local and sends nothing; see below.

## Zerostars first

A zerostar is one of the pilot's guiding principles: a doc whose id starts with `00000000` (the digits after it only
sort it within its tier). A hero root, an effort root, a feat and a repo doc declare the zerostars they work under by
scoping them (`scopes: [- <id>: {}]`), never by linking them. Katy reads them at the very top of its context, in this
order: zerostar.io's (vendored into the hero by `katy:zerostars --refresh`, under `.nosedive/zerostars/`, in full), then
the focused effort's and the hero's (name, link and gist). The block is the first field of `katy:onboard` and
`katy:connect`, the first thing the compaction reminder prints, and comes back on an effort switch.

Katy hands a subagent a feat, never anything else, and its brief opens with that feat's block,
`katy:zerostars --feat <quid> --print`: zerostar.io's, then the feat's own and its repos' (in full), then the effort's
and the hero's. Then the subagent runs `nosedive jump <quid>` when the hero wears nosedive-work or nosedive-legacy, or
reads the feat's brief directly. `katy:zerostars` lists them with tier and source, and `katy:zerostars --migrate` turns
old `zerostar` links into scopes (a `zerostar.feat` link stays a feat unless `--feats`).

## Tested setups and the doctor

Katy has been tested on few setups, and on any other things may break: katy can't guarantee
things work on an untested setup, so a pilot on a different setup gets a hard ask once per session. The list is katy's own,
[`lib/katy/tested-setups.ts`](lib/katy/tested-setups.ts), vendored like the zerostars and changed only through a reviewed
PR once katy has run on a new setup end to end. Today it is Claude Code (`claude-code`) with Opus 5.5.

- The session says what it runs on: `katy:onboard` and `katy:connect` take `--harness` and `--model` (its own model id,
  self-reported; become-katy has it pass the id its harness runs it as). The model matches loosely: case, spaces, dots
  and dashes, a provider prefix (`anthropic/`, `us.anthropic.`), a bracketed variant (`[1m]`) and a version or date
  suffix don't count, so `claude-opus-5-5` and `Opus 5.5` both match.
- Onboard (and connect) return `setup`: `{status, tested, harness, model, known, file, confirmed, pending}`. `status`
  is `tested`; `untested`, a harness or model katy hasn't been tested on, with `ask`: "katy hasn't been tested on
  <setup>; things may break. Continue?", which the playbook makes katy's first act, a hard ask; or `unknown`, when the
  session didn't say its harness, or said a tested harness but no model (a claim from before `--model`, a plain
  onboard): then `hint` tells the session to rerun with `--harness` and `--model`, the pilot is never asked, and
  nothing is refused. A reconnect of the same session that leaves out `--harness` keeps the harness it said; one that
  leaves out `--model` never carries a model forward (below). `setup`'s `model` is the working model (below), for a
  session holding katy.
- Enforced: while the session's setup is untested and unconfirmed, these refuse with code `untested-setup` (status
  423), whoever calls them: `push`, `pr --ensure|--attach|--upload`, `effort` that switches, makes or retires,
  `effort-switch`, `agent <name> --worktree`, `hire`, `fire` and `state compact`. The gate exempts no writer (an app's
  rpc or a token is no proof katy's own session isn't asking), so an app's call waits for the yes too. Rest's `stopped`
  differs: it lets an app's `effort-switch`, `hire` and `fire` through, since the pilot sets Rest from an app.
  `katy:hook agent-start` denies the Agent tool call as well. The refusal says what to ask, and, for a session that is
  on a tested setup but said the wrong harness or model, to reconnect with
  `katy:connect <session> --harness <harness> --model <id>`; once its hooks have observed the model, it names that
  model instead (and the one the session said), and that switching back to a tested model clears it.
- What the code can't close, by design: `--model` is self-reported (katy takes the session's word for what it runs
  on, until its hooks observe another, below); and what its hooks observe is only as true as the hook input: a
  `katy:hook stop` (or `user-prompt`, `agent-start`) run by hand with a forged `transcript_path` records whatever model
  that file names, so the session itself could pass for a tested model; the observation catches a harness's own switch,
  not a session lying about it; the session runs `katy:setup --confirm` itself, as it records the pilot's word on their rules, so the code holds
  katy to asking and the yes is the pilot's in the chat; and with no session connected there is no claim, so no setup
  gate (Rest still applies).
- `katy:setup <session> --confirm`, on the pilot's yes, records it once for the session: with the claim beside the
  sign-off, and as a `setup` event in the conversation, so the pilot's state ref carries it. The sign-off covers it
  (`setup` in the signed record and its digest; a record without one hashes as before): one made after it carries it,
  and one already made is made again with it. It holds for the harness and the working model it was given for: a
  compaction's reconnect keeps it while those stay the same; a new session, another harness, or another working model
  (said on a reconnect, or observed later by the hooks), asks again.
- A session connected before this katy has no model on its claim: until its hooks observe one, its setup is `unknown`,
  nothing is refused, and katy reconnects with `--model` when it next onboards (onboard's `next` carries only what the
  session said, so it is copy-pasteable). Once they observe a model (below), the setup is judged by it: an untested
  one is refused as above, and katy posts its "Model changed" notice so the pilot knows why.
- The model can change under the session (the pilot's model switch, a fallback, a compaction that resumes on another
  one). In Claude Code, `katy:hook stop`, `katy:hook user-prompt` and `katy:hook agent-start` (either mode, katy's own
  session only) read the
  model of the latest main-chain assistant entry (`message.model`; sidechain and `<synthetic>` entries skipped) from
  the last 4 MiB of the hook input's `transcript_path`, best effort: no transcript or no model records nothing, and the
  hook never fails. The claim records it as `observed: { model, at }`, and the **working model** is the observed one,
  else the self-reported `--model`; the gate above, onboard's `setup` and `katy:setup` judge the working model. Other
  harnesses observe nothing, so theirs stays self-reported. The gap: a switch is seen at the next of those hooks, and
  UserPromptSubmit still reads the turn before the switch, so in the first turn on the new model a publishing command
  run through Bash before any Agent call or the turn's Stop is judged by the model seen before. A PreToolUse hook on
  every tool call would close it, at the cost of starting nosedive on every call, so katy doesn't; the playbook has katy
  publish nothing in the turn the pilot switches its model.
- When the observed model differs from the claim's (matched loosely, as above), or the claim has no model and katy
  hasn't been tested on the observed one, katy posts a message to the pilot, titled "Model changed" (attention `look`),
  naming the models and, on an untested setup, that it publishes or starts nothing until they say to continue; its id
  is the claim's `observed.warning`. Each model is told once per session (`observed.warned`, by model): a drift seen
  again, or a session switching back and forth, posts nothing more, and a drift to a third model posts once for it.
  The claimed model seen again clears the warning with no new message and no new ask.
- On a reconnect of the same session (a compaction's, a restart's, or one by hand), the claim keeps `observed`, so the
  working model stays the observed one whatever `--model` says: one whose `--model` names the observed model ends the
  drift (the claimed model becomes it and the warning clears; the models already told stay told); one naming another
  model keeps the drift and its warning. The pilot's yes stays while the working model does. Another session's connect
  or take-over starts with nothing observed, judged by its own `--model` until its hooks see one.
- A reconnect never carries a model forward (the session may have restarted on another). One that leaves out `--model`
  leaves katy not knowing the model: the claim drops its `model` and records `modelUnknown: {at, was}` (`was`, the
  working model before it, null when there was none), and the connect answers `model: null` with that `modelUnknown`.
  (A session's first connect without `--model` stays as above: `unknown`, nothing refused.) Until a connect says a model
  or Claude Code's Stop or Agent-call hook observes one (not UserPromptSubmit's, which reads the turn before the
  prompt, so maybe from before the reconnect), there is no working model: `setup` is `unknown` but `pending`, its
  `hint` naming `katy:connect <session> --harness <harness> --model <id>` and its `ask` the words for the pilot, and the
  untested-setup gate refuses as for an untested setup, saying so and naming `--model`; the approved-model gate refuses
  KnowBoss work too (no model is not approved). `katy:setup --confirm` records the pilot's yes for no model, which
  lifts it until a model is said; `setup` then has no `ask`, and its `hint` still says to name the model. The pilot's yes from before stays on the claim, holding again once the model said or
  observed next is the one it was for. What the hooks observed before stays on the claim, judged by nothing meanwhile,
  so a `--model` said after it can't talk past it.
- A reconnect whose `--model` differs from the model katy knew the session by (the claimed one, else the one before an
  unknown, else the observed one) posts a "Model changed" message (attention `look`) naming both, the model katy judges
  by, and whether it publishes; not when it names the observed model, which the hooks' notice covers.
- After a compaction, `katy:hook session-start`'s reminder puts the claim's harness and the model the session runs on
  now on onboard's line (`--harness <harness> --model <id>`, which onboard's `next` carries to `katy:connect`): the hook
  input's `model` (Claude Code's SessionStart sends it, a string or `{id}`). Never the transcript's: at SessionStart it
  holds only turns from before the compaction. With none, it tells the session to add `--model <id>`.
- `katy:status` answers `model`: `{harness, claimed, observed, observedAt, working, source: "observed" |
  "self-reported" | "unknown", drift, warning, unknown}`, null with no claim; `source` is `unknown` with no working
  model, and `unknown` is `{at, was}` while a reconnect without `--model` is why, else null.

### Approved models for KnowBoss repos

Stricter than the tested setups, and for every pilot: only an approved model may do work in KnowBoss repos. The list is
katy's own, [`lib/katy/approved-models.ts`](lib/katy/approved-models.ts), vendored beside the tested setups and changed
only through a reviewed PR; today it is Opus 5.5, Opus 5.6, GPT-6.2 Sol, GPT-6.2 Astra and GPT-6.3 Astra, matched loosely as above.

- Onboard's and connect's `setup` (and `katy:setup`'s) carry `approved` (whether the working model is on the list),
  `approvedModels` and `approvedFile`.
- Enforced: while the working model (observed, else self-reported; none said is not approved) isn't on the list, each
  command whose work reaches a KnowBoss repo refuses with code `unapproved-model` (status 423), naming the model, where
  it came from and the approved list. It is checked before `untested-setup`, judges the same commands and exempts no
  writer, as that gate does. The pilot's yes (`katy:setup --confirm`) doesn't lift it, and there is no ask. The fix it
  names is a switch of the model the session runs on, in the harness (in Claude Code, `/model`); never a reconnect
  claiming another `--model`.
- Which work reaches a KnowBoss repo: a repo on `github.com/KnowBoss/*`, in any URL form git takes (`remoteParts`:
  https, git, ssh and scp-style, the scheme and host in any case, `www.` and `ssh.github.com`, a port, a trailing `/`
  or `.git`; an ssh host alias whose `HostName` is github.com, as `ssh -G` resolves it). A remote is every URL of
  `origin`: its fetch URLs and its push URLs (`pushurl`), so a fork fetched with pushes to KnowBoss counts.
  `agent --worktree` reaches its work tree's origin; every other gated command (`push`, `pr --ensure|--attach|--upload`, `effort` that
  switches, makes or retires, `effort-switch`, `hire`, `fire`, `state compact`) works on the hero, so reaches the hero's
  origin. An origin that is a local path (a nosedive cache mirror, a dock's clone) stands for the repo doc
  (`.nosedive/repos/<id>.md`, its `meta.remotes.origin`) whose id names the mirror, else for that repo's own origin,
  followed a few hops. `katy:hook agent-start` denies the Agent call when the subagent's work reaches one: the work tree
  `katy:agent` gave the name its brief carries (else the hero's), or a KnowBoss repo its description or brief names.
- A subagent's own model: an Agent call for such work that names a model (`tool_input.model`) not on the list is denied
  too, even from a session on an approved one; a call that names none runs on the session's, judged above. A model alias
  (`opus`, `sonnet`, `haiku`) names no exact model, so is not approved: leave it out. A model an agent type's own
  definition sets isn't in the call, so isn't seen.
- How a brief names one (`knowBossReposIn`, the whole of how katy reads it): a github.com URL or remote on
  `KnowBoss/<name>` in any form (`https://github.com/…`, `www.` and `api.github.com/repos/…`, `git@github.com:…`,
  `ssh://…`), or a bare `KnowBoss/<name>` slug standing on its own (as `gh -R` takes it), the owner in any case. Not
  inside a path or another host's URL, and not after a word or `-` (`/src/KnowBoss/x`, `gitlab.com/KnowBoss/x`,
  `someone/KnowBoss/x`, `MyKnowBoss/x`, `KnowBossy/x` name none), nor the owner alone or a repo's name without its owner
  (`nosedive-katy`). A brief that names one counts as work there whatever it asks, reading included: katy can't tell
  reading from writing in prose, and a deny costs only a switch to an approved model. A subagent with no such name in
  its brief is judged by its work tree alone.
- Other work goes on as before: a hero, work tree and brief that reach no KnowBoss repo are judged only by the tested
  setups above.
- What the code can't close: katy gates its own commands and the Agent call, not the session's own `git` or `gh`; the
  playbook has an unapproved session do no KnowBoss work by hand (no clones for work, branches, commits, pushes, PRs,
  issues or merges). The working model is as true as the tested setups' (above), and with no session connected there is
  no claim, so no gate.
- Reconnects: the gate judges the working model, so a same-session reconnect that keeps an observed unapproved model
  (above) is refused whatever its `--model` says, until the transcript shows an approved one; with nothing observed, the
  reconnect's `--model` is the working model, and one that leaves it out leaves the model unknown, so refused (above). Another session's take-over starts
  with nothing observed, so it is judged by its own `--model` until its hooks see one.

`katy:doctor` is a read-only preflight of the pilot's machine: the user-local setup katy
needs to run properly; onboard carries the same as `doctor`, and the playbook has katy tell the
pilot what fails right after the setup ask. Each item is `ok`, `missing` (the check answered no), `outdated` (there,
but not what the hero commits now) or `unknown` (katy can't tell: the check didn't answer, or a file it reads doesn't
parse, can't be read or is a dangling symlink), with the exact `fix`; it never changes anything. It checks Node (24 or
later), that `npx -y nosedive@dev` runs nosedive core (naming a legacy global `nosedive` on the PATH), the become-katy
skill (installed per user, a copy in the hero flagged), katy's `katy:hook` entries in the hero's `.claude/settings.json`, the user-local settings the hero declares, the
hero's `.claude/automode.json` against the user's `autoMode` (`automode`; fixed by `katy:hook install --automode`), and
the logins its repos' hosts need. Beside the items, `warnings` (present only when there are some, never failing) say
what to fix in the hero: `effort-pr` when the current effort's root, as it stands in the checkout, renders a PR
description over its host's cap, so `katy:pr --ensure` would send a summary of it; its `fix` says how many characters to cut.

- **Declared user settings.** A hero declares what the pilot's own Claude Code settings (`~/.claude/settings.json`) must
  hold in a fenced block tagged `json katy-user-settings` in its README.md or KATY.md; katy checks every declared key
  and every list entry (anywhere in its list), never a team's block hard-coded. A hero that declares none passes.
  For example, a hero whose README asks for a personal auto-mode block tags that block:

  ````md
  ```json katy-user-settings
  { "autoMode": { "environment": ["$defaults", "Source control: Azure DevOps."] } }
  ```
  ````

- **Hosts, never assumed** (not every hero has its repos on az or gh). From the
  hero's own origin and its repo docs' origins (`.nosedive/repos/*`): github.com calls for `gh auth status`;
  dev.azure.com or visualstudio.com for `az account show` and the azure-devops extension; any other host (GitLab,
  Bitbucket, plain git over ssh or https) gets one `git ls-remote` reachability check and needs no CLI. A hero with no
  GitHub or Azure DevOps repos shows no gh or az item.
- **Never a prompt, never a secret.** The reachability check runs in the hero's checkout (its repo-local and includeIf
  config apply), with ssh in batch mode (the pilot's `GIT_SSH_COMMAND` or `core.sshCommand`, with `-o BatchMode=yes`
  added), no terminal or credential-manager prompt, https giving up after 10 s of no data, and 10 s in all; a timed-out
  check's whole process group is killed. A URL is printed without its user info (`https://user:token@host/...` shows as
  `https://host/...`).
- Onboard runs the doctor once per session (kept in `.nosedive/local/katy/doctor.json`, `cached` its time), so a
  compaction's re-onboard doesn't run it again; `katy:doctor` always runs it afresh.

## Commands

Every command prints one line of JSON: `{"ok":true,...}`, or `{"ok":false,"error","code","status"}` with exit code 1.
One exception, for a person at a shell: `katy:worktrees --audit` prints its table unless `--json` is given (a failure
still prints its JSON).
`code` is stable for programs to branch on: `invalid`, `missing`, `not-connected`, `taken`, `taken-over`, `answered`,
`thread-mismatch` (`say --reply-to` with a `--thread` other than the one it answers in), `deleted` (`say`, `ask` or `propose` into a thread the pilot deleted),
`not-find-work` (`propose` in a thread a find-work request didn't start),
`read`, `no-word`, `no-hero`, `no-app`, `busy` (the log stayed locked: retry), `no-pilot`, `not-saved`, `refused` (the remote refuses the state ref's push for good), `unknown-command`,
`not-katy` (a pilot-side write from neither katy's session nor an app's rpc while a session is katy: [One katy, one writer](#one-katy-one-writer)),
`untested-setup` (a publishing command while the session's setup is untested and the pilot hasn't said yes: [Tested setups and the doctor](#tested-setups-and-the-doctor)),
`secret` (`tell` or the pilot's `thread-title` with `secrets: ask`, over a text that looks like it holds one: `details` says what and where),
`unapproved-model` (a command whose work reaches a KnowBoss repo while the session's working model isn't approved; no yes lifts it: [Approved models for KnowBoss repos](#approved-models-for-knowboss-repos));
`katy:rpc` adds `version`, `rpc-running` and `parse`.

Every text katy writes to its log as someone's words (a message, question, title, hint or finding said with `say`,
`ask`, `propose`, `close --finding` and its follow-ups, the app's `tell`, a signal's free text, and the chat hooks'
prompts and replies) has each credential in it replaced by `<redacted>` first, by one scrubber
(`lib/katy/secrets.ts`): API keys and tokens by their prefixes, JWTs, Authorization and Bearer values, `password=` style
pairs (env-style names such as `DB_PASSWORD=` too; a variable's name, `$DB_PASSWORD`, is kept), PEM private keys, connection-string keys, signed URLs' signatures
and a URL's `user:password@`. The rest of the text is kept; ids, git shas and ordinary URLs are untouched. A label that
names something (an option's button, a handoff's `--from`) and looks like a credential is refused (`invalid`), never
redacted. The state save runs the same scrubber on every event again before the push.

The pilot's own words can be asked about instead of scrubbed silently (katy-rpc 1.31.0, over `katy:rpc`):

- `tell` with `secrets: "ask"` writes nothing when the text looks like it holds a secret, and fails with code `secret`.
  `details.matches` lists each one's `kind`, `level` and place (`start`, `end`, in the text as sent), never its value.
  `level` is `certain` for a credential's own format, `maybe` for what only the pilot knows: `password: …`, "my password
  is …", a PIN, a card number.
- `secrets: "remove"` sends the text with all of them replaced by `<redacted>`.
- When every match is a `maybe`, `details.confirm` is a code: `tell` the same text with it (`confirm`) and the text is
  kept exactly, in katy's log and the state ref. It holds for that text alone, while this rpc runs. A certain one can
  only be removed or edited out.
- With neither, the scrubber works as above, and the answer has `redacted: true` when it changed the text.
- `thread-title` with `pilot` takes `secrets` too, with no `confirm`: reword it, or remove.

Images aren't read, and neither is what the pilot types straight into the agent's own prompt before its model sees it.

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
| `katy:onboard [--session <id>] [--harness <name>] [--model <name>]` | agent | Whether katy has been tested on this setup (`setup`) and the doctor's preflight (`doctor`), katy's core rules, each pilot of the hero with the pronouns their pilot doc gives (`pilots`; else they/them, katy-rpc 1.26.66), the help command to check commands against, the playbook, the hero, its rules, katy's commands, what waits, and what to run next |
| `katy:connect <session> [--harness <name>] [--model <name>] [--mode <mode>] [--take-over]` | agent | Makes the session katy, one at a time, in chat mode (default) or hook mode (`no-app` when no app runs); records its model, and says whether its setup is tested |
| `katy:setup <session> [--confirm]` | agent | Whether katy has been tested on the session's harness and model; `--confirm`, on the pilot's yes, records it once for the session (and signs again if they signed off) |
| `katy:doctor [--harness <name>]` | either | A read-only preflight of the pilot's machine: each item ok, missing, outdated or unknown, with its fix; `warnings` (never failing) for the hero, such as an effort root too long for its PR |
| `katy:mode <session> <mode>` | agent | Switches between chat and hook mode without reconnecting |
| `katy:disconnect <session>` | agent | Ends the connection |
| `katy:wait <session> [--timeout <seconds>] [--no-ack]` | agent | Hook mode: waits (110 s by default), returns the pilot's messages and answers, and marks what it returns heard in the same locked step (katy-rpc 1.26.8); `--no-ack` only looks, leaving them delivered. A close whose effort PR merged rides along as a `close-continue` item until it is carried on (katy-rpc 1.28.15; [iterations](#efforts-the-hero-pr-and-push)), and the pilot's pick on an approval card that ran out of time as an `approval-retry` item until katy replies to it (katy-rpc 1.28.19) |
| `katy:inbox <session> [--timeout <seconds>] [--max-wait <seconds>] [--fields <names>] [--format json\|text] [--no-ack]` | agent | Hook mode: waits (rounds of 110 s, up to an hour) until the pilot has said something, then shows it flat (`id`, `kind`, `from`, `thread`, `title`, `at`, `text`, `replyTo`, `answer`, ...; `--fields` picks, `--format text` adds one line per item) and marks what it showed heard; `--no-ack` hands them over without marking them heard (they come again only after a reconnect). `katy:wait` stays the raw call |
| `katy:say <session> <text> [--thread <id>] [--reply-to <id>] [--title <title>] [--effort <name>] [--kind <kind>] [--plan] [--feat <id>]` | agent | Katy tells the pilot something: in a thread, as a reply to a message, an answer or a request (acking it, in its thread), or as a new titled thread (with no `--title`, titled by its first sentence, clipped to 60 code points; the answer, the thread and the item carry `title` and `titleDerived`, so an app can show the text instead); `--plan` posts its plan for the pilot's ✓ (`--reply-to` the carry-on), which starts the hold window; `--feat <id>` sets the thread's feat (a kb doc's id, in the hero's `kb/` or an effort root's own folder, where `--at` mints, in the checkout or on an effort's branch; any other is refused, `no-feat`, and nothing is said; with no `--effort`, a thread it starts takes the feat's effort, main for a trunk feat) |
| `katy:say <session> --text-file <path> [--thread <id>] ...` | agent | `katy:say` with its text read from a file, or from stdin with `-`, so a long, multi-line text with quotes stays one plain command line a harness doesn't stop to ask the pilot about; the other options are `say`'s. The file must be a regular file of at most 64 KiB in katy's drafts dir, `.nosedive/local/katy/drafts/` (a relative path is taken from there; symlinks are resolved first), so an allowed say can't post a file the harness's read rules guard. Trailing line breaks are dropped, the path reaches neither the thread nor the answer, and the file is only read. Anything else is refused (`invalid`) and nothing is said. CLI only: the rpc lists and takes the text form |
| `katy:ask <session> <question> <options>... [--thread <id>] [--reply-to <id>] [--title <title>] [--hint:<n> <hint>]... [--recommended <label>] [--effort <name>] [--kind <kind>] [--feat <id>]` | agent | A question with buttons, each option a minted id, in a thread or as a new titled thread (titled by its first sentence when `--title` is left off, as `say`); marks the thread New; `--feat` sets the thread's feat, as `say`'s does |
| `katy:ask <session> --text-file <path> <options>... [--thread <id>] ...` | agent | `katy:ask` with its question read from a file, or stdin with `-`, as `say --text-file` reads its text (only from katy's drafts dir); the options and the rest stay arguments. CLI only |
| `katy:ack <session> <ids>...` | agent | Marks items heard, so they are not delivered again (what a `--no-ack` wait or a look handed over; a plain wait already did); another session's handoff only from katy's own session (`KATY_SESSION`, holding the claim), else `not-katy` |
| `katy:propose <session> <text> --thread <id> \| --reply-to <id>` | agent | A proposal in a find-work thread, for the pilot to approve or decline; any other thread is refused (`not-find-work`): use `katy:ask` for an approve or decline there |
| `katy:propose <session> --text-file <path> --thread <id> \| --reply-to <id>` | agent | `katy:propose` with its text read from a file in katy's drafts dir, or stdin with `-`, as `say --text-file` reads its text. CLI only |
| `katy:close <session> <thread> [--since <id>] [--finding <text>] [--follow-up:<n> <json>]...` | agent | Katy closes a thread it is done with; asked to close it, only after saying its finding there (`no-finding`). `--finding` says it and closes in one step; `--since <proposal id>` refuses a thread with any activity after that proposal (`changed`): a Sweep's Apply closes only what is as it was proposed. Each `--follow-up` (`{"text", "title"?, "options"?, "recommended"?, "hints"?, "from"?}`) is an item still needing the pilot: the close opens a thread for it, a Decide with clear choices (`options`) or from an open question (`from`, whose buttons it brings and spends), else a conversation, skips one that an open thread an earlier close opened already tracks (by `from`, or by title in the same effort), and lists both in the finding, each thread as a link brij opens (`[<title>](brij:thread/<id>)`, the title escaped and kept on one line) |
| `katy:close <session> <thread> --text-file <path> [--since <id>] [--follow-up:<n> <json>]...` | agent | `katy:close` with its finding read from a file in katy's drafts dir, or stdin with `-`, as `say --text-file` reads its text, in place of `--finding <text>`; the rest stay arguments. CLI only |
| `katy:park <session> <thread>`, `katy:unpark <session> <thread>` | agent | Katy parks an open thread, an idea or spec kept for later, or unparks it; idempotent (`changed`). A Sweep leaves a parked thread out of its rows; the pilot's word or quick action there, a question of katy's there, or a close unparks it (katy-rpc 1.26.74) |
| `katy:thread-title <session> <thread> <title>` | agent | Katy retitles a thread, open or closed, when what started it made a poor title (`say --title` only names a thread it starts); idempotent (`changed`), one line of at most 120 characters, no longer `titleDerived`. A deleted thread or the Unsorted one is `invalid` (katy-rpc 1.27.6). One the pilot titled is theirs: refused, `pilot-titled`, and `thread` lists `titledBy` (`pilot` or `katy`) so katy can tell (katy-rpc 1.28.2) |
| `katy:word <option>` | both | Succeeds only if the pilot chose that option (`via: text` and `from` when katy settled it from their message) |
| `katy:settle <session> <question> <option> --from <message>` | agent | Katy marks its open question answered from the pilot's typed word ("your rec", "yes"): the pilot's pick, `via: text`, linked to their message; katy's session only, a later pilot message in that thread only |
| `katy:presence [<here\|away\|stop>]` | both | The pilot's presence, shown as Ship, Tidy or Rest (`ship`, `tidy`, `rest` set them too); reading is open, only the pilot sets it through an app (never katy's session) |
| `katy:status` | both | Katy's connection and mode, running apps, the pilot's queue, worktrees, docks, open builds, the pilot's brains (`brains`: the live BRAIN.md first, then the parked ones newest first, each `{key, effortId, effort, current, orphaned, leftover, legacy, path, changedAt, bytes}`; read only, an older katy's name-keyed folder listed under its effort's id with `legacy`, a copy left under an effort's old name `leftover`, one matching no effort `orphaned`; a brain it can't read leaves `brains` empty with `brainsError`, never failing the status), and the sign-off in force (the session's, or the pilot's last one, carried), and other sessions' unheard `handoffs` (to katy's own session only; any other caller gets their count, `handoffsWaiting`), and the current `effort` with its `at` (null in the hero mode) and its `iteration` (`{n, branch}` when the checkout records to `<effort branch>.<n>`, else null; katy-rpc 1.26.61), and the session's working model (`model`). A worktree's (or the hero's) `dirty` is null when its `git status` failed or timed out (unknown, never clean); a worktree whose config read failed or timed out has `unread: true` (its null feat, dive and agent unknown); `worktreesUnread: true` when the worktree list itself couldn't be read; when a read that could hold an assignment failed or timed out, `unplacedAgents` lists none and `unplacedUnknown: true` says so. Overlapping status and agents calls share their git reads of the worktrees (katy-rpc 1.26.83) |
| `katy:brain <brain>` | both | Read only: one brain's text by its key (an effort's id, `hero` (`main`, its old name, reads it too, but while a leftover `main` copy is kept, `brain main` reads that copy), or a leftover's or an orphaned folder's name; rpc params `{brain}`, as `key` is the call's idempotency key), scrubbed as the state keeps it: `{key, effort, text}`; an unknown, empty or malformed one is `no-brain` |
| `katy:brain --archive` | both | Archives the live BRAIN.md unchanged, whatever its length, to `.nosedive/local/katy/archive/<key>-BRAIN-<day>.md` (`-2`, `-3` for a same-day one; never overwritten, read back byte for byte), before katy's session compacts it: `{archive, lines, host}`, the machine it is local to (archives never go on the state ref); no live brain is `no-brain` (katy-rpc 1.26.75) |
| `katy:brain --list` | both | Read only: the pilot's brains alone, `{brains}` (or an empty list with `brainsError`), each as `katy:status` lists it, without the rest of the status: what an app's brains view reads, at a fraction of status's cost (katy-rpc 1.28.7) |
| `katy:rules <session> [<ids>...]` | agent | Records the pilot's word on their own rules (only what changed since their last sign-off is asked; the rest carries across sessions); once every rule is resolved, their sign-off (with the claim, in the conversation and on their signatures ref) |
| `katy:signoff <digest>` | both | The sign-off a commit's `Nosedive-Katy` trailer names, verified against the pilot's signatures ref |
| `katy:thread [--limit <n>]` | app | The conversation, oldest first, with katy's connection; each thread's `feat` is `{ id, name }` (the doc's name now) or null. A draft is visible here with `draft: true` and `draftAt`; katy's own session must not act on it until it is sent |
| `katy:tell <text> --pilot <user> [--device <id>] [--via <app>] [--thread <id>] [--images <names>] [--command <name>] [--instruction <text>] [--effort <name>] [--draft]` | app | The pilot tells katy something, with images and a `/katy:` command; it waits even while katy is disconnected. `--draft` creates a visible thread but keeps it out of `wait`, `inbox`, and Sweep rows |
| `katy:send-draft <thread> --pilot <user> [--device <id>] [--via <app>]` | app | Sends a draft's original message to katy's next wait, keeping its original timestamp and adding `sentAt`. The pilot's own next word in that draft sends it first, then delivers their new word |
| `katy:braindump` | pilot | Queues a local brain refresh for Katy |
| `katy:handoff <text> --from <label>` | session | Another session in the hero (not katy's) hands katy its notes (`<text>` of `-`: read from stdin, for a quoted heredoc): queued for katy as kind `handoff` (`label`, `text`, `source: session`), even with no katy connected; katy's wait hands it over in hook mode, and `katy:status` and `katy:onboard` list the unheard ones as `handoffs` (katy acks each with `katy:ack`) in chat mode. Not guarded, and never the pilot's word: it answers no question, approves nothing, goes in no thread (`--thread`, `--title`, `--kind` and the like are refused), refreshes no claim, and isn't in `katy:thread`'s items. Secrets in it are redacted before it is written; text at most 8192 characters (`too-long`); the label one line of at most 80, no control, bidi or zero-width characters and nothing that would be redacted; a new one from the same session (`KATY_SESSION`) under the same label replaces that session's unheard one, and past 5 unheard a new one is refused (`too-many`, 429) (katy-rpc 1.26.15) |
| `katy:handoff --text-file <path> --from <label>` | session | `katy:handoff` with its notes read from a file in katy's drafts dir, or stdin with `-`, as `say --text-file` reads its text, so long notes stay one plain command line with no heredoc; redacted and limited as the text form. CLI only |
| `katy:answer <question> <option> --pilot <user> [--device <id>] [--via <app>]` | app | The pilot's word on a question |
| `katy:withdraw <id>` | app | Takes back a message katy has not heard yet: refused `read` once a plain `katy:wait` has returned it (it marks it heard); only a `--no-ack` wait leaves it delivered, where katy gets a `retract` |
| `katy:close <thread> --pilot <user>` | app | The pilot's Close anyway; katy hears it |
| `katy:reopen <thread> --pilot <user>` | app | Reopens a closed thread; katy hears it |
| `katy:park <thread> --pilot <user>`, `katy:unpark <thread> --pilot <user>` | app | The pilot parks an open thread (an idea or spec kept for later) or unparks it; idempotent, guarded (`not-katy` unless katy's session or a running app), not handed to katy. Threads carry `parked: true`, `parkedAt` and `parkedBy` (`pilot` or `katy`) only while parked (katy-rpc 1.26.74) |
| `katy:thread-title <thread> <title> --pilot <user>` | app | The pilot renames any thread, katy's or their own, open or closed; idempotent (keeping a derived title's text counts once), guarded (`not-katy` unless katy's session or a running app), not handed to katy (it reads the new title with the thread). A `title` event in the thread's history; `thread` lists it as the thread's `title`, `titleDerived` gone (katy-rpc 1.27.6), `titledBy: pilot`, which katy's own `thread-title` never overwrites (katy-rpc 1.28.2) |
| `katy:delete <thread> --pilot <user>` | app | Deletes a closed thread: a tombstone, none of its text or images |
| `katy:seen <thread> --pilot <user>` | app | Clears a thread's New mark |
| `katy:close-request <thread> --pilot <user>` | app | Asks katy to close a thread if it is done (checking until katy answers) |
| `katy:help-request <thread> --pilot <user> [--message <id>]` | app | The pilot's Help: asks katy to explain a message, a question or the thread and recommend a safe way on (`asked: help` until katy answers) |
| `katy:thread-request <thread> <kind> --pilot <user> [--message <id>] [--until <when>]` | app | The pilot's quick action on a thread: `status` (where it's at), `help`, `proceed` (go with katy's recommendation, answered `via: action`), `snooze --until`, `close` (wrap up: the close request, kept for older apps), `drop` (stop its work, then close), `carry-on` (the pilot's ✓: katy posts its plan, then closes the thread and follows it when the hold window runs out) or `hold` (keep it open; katy does none of the plan) |
| `katy:unsettle <question> --pilot <user>` | app | Undoes an answer katy settled from the pilot's message: the question's buttons are live again; katy hears it |
| `katy:find-work <agent> <category> --pilot <user> [--hint] [--effort] [--hero-pr]` | app | Asks katy to find work for an idle agent on the roster, in a category of the current effort's, in a thread of its own |
| `katy:find-work --idle <category> <agents>... --pilot <user> [--hint] [--effort] [--hero-pr]` | app | The idle slots: asks katy to find work for every agent listed (each on the roster and idle), in one thread titled "Find work for <n> idle agents (<effort>)"; over rpc, `agents` (a list) in place of `agent`; the request carries `agents`, the names comma-joined (katy-rpc 1.26.11) |
| `katy:find-work-categories [--effort <name>]` | both | Find work's categories: the effort's own, else its stage's; tidy only in the hero mode (`--effort hero`, or `main`); six with no effort |
| `katy:proposal-approve <thread> --pilot <user>` / `proposal-decline` | app | The pilot's word on katy's proposal in a find-work thread |
| `katy:push-request --pilot <user> [--effort] [--branch]` | app | Asks katy to push the effort's branch |
| `katy:close-iteration-request --next iteration\|done --pilot <user> [--effort] [--branch]` | app | Asks katy to close the effort's iteration (`push --close-iteration`), then cut the next one or, done, retire the effort |
| `katy:effort-switch <to> --pilot <user> [--from] [--branch]` | app | Asks katy to switch effort (or to the hero, `hero`; an older app's `main` still works): a "Switching to <to>" thread, a stand-by message, then katy prepares the git environment and says ready or what failed ([the switchover](#the-effort-switchover)) |
| `katy:hire --pilot <user> [--name <first-last>]` / `katy:fire <name> --pilot <user>` | both | The pilot's roster changes: written to the roster, and katy hears them (fire: idle only, never the last) |
| `katy:agents` | both | The roster: each name idle or busy (in a worktree, or held by the agent hooks for a running subagent), with its feat, dive, subagent and last activity; busy over 5 minutes with no worktree is `unplaced`; `unread` lists the work trees whose git reads failed or timed out (the main checkout when its worktree list or `extensions.worktreeConfig` did): who works there, or when, is unknown, not idle, and no name is flagged `unplaced` meanwhile. Overlapping agents and status calls share their git reads (katy-rpc 1.26.83). A busy agent with background work of its own still running shows `waiting: { what, since }`, never idle, and an idle one whose wait timed out `staleWait` (katy-rpc 1.27.5). A name a katydid local job holds is busy with `started.type: "katydid-job"` and `started.job: { id, title, thread, harness, pid }`, never `unplaced` (katy-rpc 1.30.0) |
| `katy:worktrees --audit [--json]` / `katy:worktrees <dirs>... --audit [--json]` | both | Read-only: which of the worktrees and clones agents leave behind (and those in any folder named, such as a scratch directory) are safe to delete, each with its evidence, whether its work is merged, superseded or merely pushed, its verdict (SAFE, KEEP, CHECK) and removal command; a table at a shell, the same rows with `--json` ([Leftover worktrees](#leftover-worktrees-katyworktrees---audit)) |
| `katy:agent <name> --worktree <path> [--feat <id>] [--dive <id>] [--pr <url>]` / `katy:agent <name> --done` / `katy:agent <name> --waiting <what>` / `katy:agent --job <id> --title <title> [--seat <name>] [--thread <id>] [--harness <name>] [--pid <pid>]` / `katy:agent --job <id> --done` | agent | Gives a name a worktree (the hero's, or any git work tree, recorded with its repo, branch and PR) before katy starts that subagent; releases it on its final report; marks it waiting on background work of its own ("Subagents: the roster", katy-rpc 1.27.5); seats a katydid local job on its named seat if idle, else any idle one, picked and held under started.json's lock, and frees it at the job's end; a seat whose katydid process is gone is reaped (katy-rpc 1.30.0) |
| `katy:approval <approval> <outcome> --command <command>` | app | An approval card's outcome (allow, deny, ask, timeout), so katy can follow up a deny |
| `katy:approval-request <tool> --cwd <dir> [--input <json>] [--session <id>] [--agent-id <id>] [--agent-type <type>]` | both | Records an approval card for a call the harness would prompt for: an unverified caller, what (secrets redacted), the ask rule it looks like, its grade; answers `expect` for the wait (katy-rpc 1.26.34; below) |
| `katy:approval-wait <approval> --digest <digest> --expires-at <time> [--key-id <key>] [--timeout <seconds>]` | both | Waits for the pilot's Allow or Deny on a card, checked against what `approval-request` answered, up to its expiry; answers the card as it ended |
| `katy:approval-decide <approval> <outcome> [--pilot <user>]` | app | The pilot's Allow or Deny on a card, signed by brij's own named rpc, which holds the key (`not-app` otherwise; `changed` for a card that no longer shows its call); recorded as `approval` is |
| `katy:approval-recommend <session> <approval> <recommendation> <reason> [--rule <rule>]` | katy | katy's recommendation on a pending card, `approve`, `deny` or `ask` with a one-line reason (and the `ask` rule that applies), shown on brij's card; advisory only, it never decides the card (`not-katy` from any other session; the card's `recommendedBy` is `katy` or `unverified`; the first stands, a later one `already-recommended` with the card's own in `details`; `already`, `expired`) (katy-rpc 1.26.48; below) |
| `katy:approval-review` / `katy:approval-review <setting>` | both | The pilot's approval review, on by default (`katy: { approval-review: on\|off }` in the local config): while on, katy's wait hands back each card brij shows until katy recommends on it, and the compaction reminder lists the ones waiting. Reading answers the setting and each pending card's `reviewed`; `on` or `off` sets it, from the pilot (an app such as brij while katy is connected), never katy's session (`not-pilot`) (katy-rpc 1.28.12; below) |
| `katy:approve-wait` / `katy:approve-wait <seconds>` | both | How long an approval card waits for the pilot, 5 to 500 s (`katy: { approve-wait: <seconds> }` in the local config, else KATY.md's `Approve wait`, else 300 s): when it runs out the agent is denied, told to stop and report, and the ask becomes a Decide whose pick comes back as an `approval-retry` item. Reading answers `approveWait` with its `source`; a whole number of seconds sets it (outside 5 to 500, the nearest bound), from the pilot (an app such as brij while katy is connected), never katy's session (`not-pilot`) (katy-rpc 1.28.19; below) |
| `katy:import <source> --events <file> [--heard <ids>] [--drop <paths>]` | app | An app's old conversation, imported once: each event kept by its id, placed by time, heard where the old store had it heard; the next save drops the old store's state-ref paths |
| `katy:state-file <path>` | app | One file at the pilot's state ref, fetched first: what an app migrating from its old store there reads |
| `katy:retag <session> <thread> <effort>` / `--feat <feat>` | agent | Moves a thread to an effort (or the hero, `hero` or `main`), or to its feat's effort |
| `katy:thread-feat <session> <thread> <feat>` | agent | Sets a thread's feat (a kb doc's id, as `say`'s `--feat`; any other is refused, `no-feat`; a deleted thread is refused, `invalid`), or clears it with `none`; katy's session only, idempotent |
| `katy:thread-assign <session> <message> --thread <thread>` / `--new --title <title> [--feat <feat>]` | agent | Files a chat turn (the message and its reply) into a thread, or starts one with its feat and effort; the current thread follows |
| `katy:efforts` | both | The effort roots (never a bare branch) and the hero mode (`mode: hero`), the current one, its Find work (each row has its `lead`, the root's `meta.lead`, else the deprecated `meta.pilot`, and `pilot`, the same, kept for older apps; katy-rpc 1.26.81), and `at`: the `--at` new docs are minted with while an effort is current (its root's quid; null in the hero mode), and `iteration` (`{n, branch}`, also on each row, when a branch records to `<effort branch>.<n>`; katy-rpc 1.26.61). Each row has `established` (boolean): true when the trunk (origin's as last fetched, no network) lists its root, false while it rides only its effort branch, so an app can mark a branch-only effort (katy-rpc 1.26.56) |
| `katy:efforts --match <words>` | both | The same, and `matches`: the effort roots it reads (the trunk, the local branches, every effort branch on origin and the pilot's own pilot branches) whose name or gist share words with what the pilot wants to focus on, best first (`name`, `score`, `words`, `weak`, `gist`, `branch`, `lead` (`pilot`, the same, kept for older apps), `mine`, `current`; `weak`: one gist word alone, a mention, not a recommendation), and `retired` (`name`, `why`): the matching roots left out as retired or stale (`branch-gone`: origin has no branch of the effort's; `root-gone`: its branch's tip on origin no longer holds the root; `merged`: its branch is merged into origin's trunk and the root isn't there), unless the local branch recording to the effort has commits origin's trunk lacks: that is live work (a root not pushed yet, say), never retired. Filler ("the", "effort", "fix", "update") doesn't count; 2-letter words count only as an effort name's segment (`ci` for `ci-gates`); plurals are singular on both sides. No words left, or a bare `--match`, is `invalid`. katy checks it before it recommends a new effort, and recommends a strong match of the pilot's own first (katy-rpc 1.26.23). A word of 5 letters or more that matches no effort word exactly matches one a typo away (1 edit; 2 from 7 letters; a swap of two letters is 1), listed in `fuzzy` (`["martixc→matrix"]`, for a "did you mean"); a match on typos alone is `weak` (katy-rpc 1.26.76) |
| `katy:effort <name>\|main` | both | Switches the main checkout to an effort's branch, or the trunk, through [the switchover](#the-effort-switchover) as `katy:effort-switch` runs it (its thread, the lock, `nosedive.hero`); refuses a dirty or mid-rebase checkout, a dive on deck, or a switch already under way; an effort another pilot leads is switched to as its helper (`helper: true`; it stays theirs, and only a handover, `--assign`, changes its lead; one worked on the trunk is current for that helper alone while their helper marker names it; `katy:push`, `pr --ensure` and `pr --attach` stay its lead's, refused `helper`); in Rest it is allowed only once Safe to switch is posted (it pushes only the pilot's own state) (katy-rpc 1.26.67); while katy is claimed, guarded as `effort-switch` is (katy's session states `KATY_SESSION`) |
| `katy:effort --new <name> [--branch] [--lead] [--from <effort>]` | both | Makes an effort root (minted by core's `crud katy:effort`, so in the canonical form crud writes: the bare `kind: effort` and katy's scope) and its branch; `--lead` names its lead (`meta.lead`; default the pilot asking); `--pilot` is `--lead`'s older alias, still taken |
| `katy:effort --assign <dash> [--dry-run]` / `--retire <name> [--into <effort>] [--dry-run]` | both | A dash's handovers (each writes the effort's `meta.lead`, renaming a deprecated `meta.pilot` where it stands), or the retirement of an effort whose PR merged (or, `--into`, whose branch another effort's holds whole: its threads move there), as commits and the plain pushes for a subagent to run with the pilot's word; a retire never pushes the trunk: its commit goes up on `nosedive/katy/retire/<name>` and a second run opens its PR into the trunk |
| `katy:effort --check <dive>` | both | design-read-only, for a land gate: no work branch and no code in a design effort's dive, and no dive moves a stage |
| `katy:pr [--refresh]` | both | The current effort's PR, through gh or az by origin (cached 5 minutes), with `heroPr` (the current iteration's PR, null once it merged, until `--ensure` opens the next) and `lastPr`, the last merged one (katy-rpc 1.28.17) |
| `katy:pr --ensure [--dry-run] [--overview <file>]` | both | Makes the effort's PR a draft when missing, or describes it. An effort's description is its root doc's body as written (front matter dropped, relative links, `href` and `src` made the doc's URL on the effort branch, images its raw file on GitHub; mermaid stays a code block, shown as code on Azure DevOps), then one line per repo its current iteration's `work-prs` are in (the repo each URL names, labelled by its repo doc when one has that remote) with their counts by state (`**tool**: 31 merged · 4 open · 2 draft`); nothing trimmed or added. Over the cap (3950 characters on Azure DevOps, 65486 on GitHub) the root is summarised: its sections kept whole while they fit, then a note linking the full root on the effort branch and naming the rest (never cut mid-line). An effort in iterations is titled `<effort title>: iteration <n>`. With no effort root: overview kept, feats as `##` to `####` headings by parent (deeper, bold bullets), each with its commits, its doc's `## Diagram` (an uploaded image on Azure DevOps, by `mmdc`) and `## Proof`, trimmed to the cap (commit lines first, then gists, then diagrams become links); `--dry-run` answers the `body`; records `hero-pr` |
| `katy:pr --list` / `--attach <number> [--effort]` / `--upload <file>` | both | Open PRs of the effort and its dives' work branches; records an existing PR; an image for the overview (Azure DevOps) |
| `katy:pr --ready-check [--effort <name>]` / `katy:pr <ref>... --ready-check` | both | Read only: is each PR ready to ask the pilot to merge? The flag and the refs go in any order (`katy:pr --ready-check <ref>...` runs it too). A `<ref>` is a PR's URL (GitHub, a GitHub Enterprise host `KATY_GH_HOSTS` names, or Azure DevOps; another host is `untrusted-host`), `owner/name#<n>` or a number of the hero's origin; none is the current effort's PR. One line: per PR its state, draft, head, `ci`, `dco`, `behindMain`, `mergeable`, whether its `## Proof` names the head, whether its `## Value` is there and filled (`value`), `ready` and the named `blockers`. Needs open, not draft, CI and DCO green on the head, not behind, mergeable, a current Proof and a filled Value (whatever else is true, a Proof of n/a included); a check it can't read is a blocker. Moot findings, an independent check and the pilot's word stay the caller's (katy-rpc 1.26.10; Value 1.26.64) |
| `katy:push [--dry-run] [--request <thread>] [--gist:<bucket> <text>]...` | agent | Compacts the effort's branch into one commit per bucket, the files deciding each subject through core's classifier (`root(hero)`, `root(<root>)`, `feat(<feat>)`, `katy:` for KATY.md, `agents:`, `misc:`), whatever the hero's setting; on a core without the classifier, one commit per feat, as before. With the hero's `commit-subjects` check on for the branch it re-checks it with core's check first (and refuses on a core without it). Then, on the pilot's word (`--request`: their Push request), runs the lease push itself with core's pre-push hook, then realigns and describes the PR; `--dry-run` answers the planned commits. Refused on an iteration branch (`iteration`, katy-rpc 1.26.61) |
| `katy:push --close-iteration [--done] [--dry-run] [--request <thread>] [--gist:<bucket> <text>]...` | agent | Closes the iteration the checkout records to, in one flow ([iterations](#efforts-the-hero-pr-and-push)): on the pilot's word (`--request`: their Close iteration request) merges the trunk in and pushes it, fast-forwards the effort's branch to it, compacts it and runs the lease push itself; then describes the PR as `<effort title>: iteration <n>` and watches it, so katy's wait hands back a `close-continue` item when it merges (katy-rpc 1.28.15); once merged, cuts iteration n+1 and answers what the closed iteration brings, its `work-prs` with their states (`brings`, katy-rpc 1.28.20), or, with `--done` (kept in push.json), none: the effort is done. Refused off an iteration (`no-iteration`) |
| `katy:assess [--repos <names>] [--baseline-until <date>]` / `--write <file> [--dry-run]` | agent | The quality assessment, opt-in by KATY.md's `## Quality assessment` section: pulls each repo's numbers through gh or az (no model); commits katy's report, counts and links only, to the section's target branch, linked from its Reports |
| `katy:asker --cwd <dir> [--session <id>] [--agent-id <id>] [--agent-type <type>] [--dive <id>]` | app | Who asks for an approval (KATY, the roster name where the command runs, else a subagent of KATY), with the feat and dive, for an app's approve hook |
| `katy:build start <thing>... [--feat <id>] [--session <id>]` / `list [--all]` / `show <id>` / `note <id> <what> <text>... [--by] [--ref] [--state] [--proof] [--check] [--owner] [--fix] [--why]` / `ready <id>` / `close <id> [--reason]` | agent | "katy, build <thing>": the build record (thing, feat, dives, PRs with Proof and check, decisions, blocking questions, friction and its fixes), kept on the state ref so a compaction loses nothing; `--check` takes a verdict first (`pass: …` or `fail: …`), a pass naming what ran; placeholder Proof (`no`, `none`, `n/a`, empty) is refused; only `ready` marks a build ready, giving the one report, refused (`not-ready`, `details.missing`, each with the `katy:build note` that fixes it) while anything is missing or a check failed, and `closed` on a closed build |
| `katy:rpc [--app <name>] [--protocol <version>]` | app | All of the above as JSON lines over stdio, with change events; one per app, versioned |
| `katy:perf [--commands <names>] [--warm <n>]` | both | Read only: what the rpc's reads cost on this hero, repeatably. Each command (default `status,agents,efforts`; also `thread`, `find-work-categories`, `brain-list` (`brain --list`); anything else `invalid`) runs as an unnamed rpc runs it, in a fresh node process of its own: once cold, then `--warm` times (0 to 20, default 3). Per call: wall time `ms`, the longest event-loop stall `stallMs`, and the child processes it started, `spawns` (`total`, by program, and git's by subcommand), counted by wrapping node:child_process in-process, no strace; deterministic for a fixed hero. Never connects to a running `katy:rpc` or takes an app's slot, and runs with no `KATY_SESSION` or `KATY_TOKEN`. Answers `results` (`{command, cold, warm}`; warm's `ms` the median, `stallMs` the longest, `spawns` the last run's); a short table on stderr. `KATY_PERF_CONCURRENT=<n>` (1 to 8, default 1) runs each sample as `n` calls at once, as overlapping rpc requests run them: its time is the batch's, its spawns all of theirs; the answer says `concurrent`. Not one of the rpc's commands |
| `katy:state save [--reason <reason>]` | both | Saves katy's live state (BRAIN.md, worktree contexts, the claim, the conversation) to the pilot's state ref, merged, never forced |
| `katy:state restore [--force]` | both | Restores it on this machine: the conversation merged, files the state changed written |
| `katy:state compact` | both | On the pilot's word only: the state ref's history replaced by one commit of its tip |
| `katy:log` / `katy:log --rotate [--days <n>]` / `katy:log --thread <thread>` | both | Katy's conversation log: its size and archive; a rotation that moves whole closed threads with no event for more than `<n>` days (3), and nothing waiting in them, out of the live log into a dated segment beside it (`.nosedive/local/katy/archive/log-<day>.jsonl`, created exclusively, fsynced and read back before the live log is rewritten under its lock); or one thread's history by id, live or archived. Rest and Wrap up for me rotate too, at most twice a day. An archived thread drops off the lists; any write naming it brings it back live first; the state ref keeps everything, and a restore leaves archived threads archived (katy-rpc 1.26.79) |
| `katy:watch-pr <url> [--katy-thread <id>] [--thread <comment-thread>] [--asked <user>] [--days <n>]` / `katy:watch-pr --list` / `katy:watch-pr --drop <watch>` / `katy:watch-pr --mine <state>` / `katy:watch-pr --drop <watch> --katy-thread <id>` / `katy:watch-pr --follow-effort <effort> --katy-thread <id>` / `katy:watch-pr --unfollow-effort <effort> --katy-thread <id>` | both | Watches a PR comment thread katy opened (GitHub or Azure DevOps) and turns each new reply (and, on a whole GitHub PR, each review) into a `pr-reply` inbound item in the watch's home thread (with no `--katy-thread`, the PR's own); one watch per PR, other threads following it with a `pr-pointer` each round; lists and drops the watches, or one thread from one; `--mine on` watches the pilot's own open PRs and turns each round of new reviews into one `pr-review` item for katy's Decide; `--follow-effort` has a thread follow every PR an effort lists (below, "PR watches"; katy-rpc 1.27.0, 1.28.0, 1.28.3) |
| `katy:hook pre-compact` / `katy:hook session-start` | harness | Compaction hooks: save katy's state before; re-onboard katy's session after |
| `katy:hook user-prompt` / `katy:hook stop` | harness | Chat-mode hooks: log the pilot's prompt and katy's final reply of each turn; in either mode, note the model the session's transcript shows |
| `katy:hook agent-start` / `katy:hook agent-brief` / `katy:hook agent-stop` | harness | Agent hooks: hold a roster name for each subagent katy starts (deny when the roster is full, on work for a KnowBoss repo on an unapproved model, or on an untested setup the pilot hasn't said yes to, judged by the model the transcript shows), tell the subagent its name, release it when it stops |
| `katy:hook permission` | harness | Approvals: a prompt the harness is about to raise is routed to a card on brij's page (PermissionRequest); a router, not a security boundary |
| `katy:hook katy-only [--for <command>]` | harness | PreToolUse on Bash, one hook limited by one `if` (`Bash(*katy:* *)`) to calls naming a katy command: a text guard against an honest subagent's mistake, not a boundary. Denies a subagent's (`agent_id`) `approval-recommend`, and its `katy:wait` or `katy:inbox` in katy's own session; marks each `approval-recommend` it sees on the cards it names, so the card says who recommended (`recommendedBy`). `--for` is informational |
| `katy:hook install [--local] [--nosedive <command>]` | both | Adds the compaction, chat, agent and approval hooks (and an `ask` rule for `state compact`) to the Claude Code settings of the hero checkout it runs in (NOSEDIVE_HERO's, else the cwd's) |
| `katy:hook install --automode [--dry-run]` | both | Puts the hero's committed `.claude/automode.json` (an object whose only keys are `environment`, `allow`, `soft_deny` and `hard_deny`, any of them, each an array of strings that may hold `$defaults`) into the `autoMode` key of the user's Claude Code settings (`~/.claude/settings.json`, or `$CLAUDE_CONFIG_DIR/settings.json`), the only place Claude Code reads it from, and touches no other key: only the autoMode's own text is rewritten, every other byte (layout, key order, a big integer's digits) stays as it was. Refuses (`invalid`) a source that isn't one, and (`invalid-settings`, naming the parse error but never quoting the file's text) a settings file that doesn't parse, can't be read or is a dangling symlink, both left untouched; makes the file as `{}` when there is none; backs it up beside it first (`settings.json.bak-<UTC date and time>`, `-1`, `-2` for another that second; beside a symlink, not in the tree it points into), writes a temp file in the same directory (its name random in part, so two writes in one millisecond never meet, and opened only if new) and renames it over, reads it back (the exact text meant), and restores the backup if that fails (`write-failed`, `verify-failed`); a file another writer changed meanwhile is left as it is (`changed`). Answers `file`, `changed`, `keys` (`added`, `changed`, `removed`, `unchanged`), `backup` and `restart` (Claude Code reads its settings at start: restart it); never another key's value. A second run says unchanged and writes nothing; `--dry-run` writes nothing. `katy:doctor`'s `automode` item says `ok`, `missing` or `outdated`, or `unknown` when the source or settings file can't be used (read only) (katy-rpc 1.26.29) |
| `katy:save-state` / `katy:restore-state` | both | The same as `state save` / `state restore`, kept for apps that call them |

Katy's presence is `disconnected`, `listening` (in a wait), `busy` (connected and working) or `stale` (not heard from
for 30 minutes).

## Efforts, the hero PR and Push

An effort is a root of the hero of katy's effort kind, in the canonical form `nosedive crud <id> --kind katy:effort` writes
and `katy:effort --new` mints through core's `crud katy:effort`: the bare `kind: effort` and katy's scope, pinned to the kind's
schema. The literal `katy:effort` and an earlier bridge cape's `bridge:effort` still read with no warning; a bare `kind: effort`
with no canonical scope, or a stale schema pin (one other than the digest core recorded for the katy that runs), reads with a warning on stderr (one another cape owns canonically reads, never warned of or re-kinded); `katy:doctor` names every root to re-kind (`effort-kind:<name>`), fixed by that
crud command. Its `meta.hero-branch` is the branch its hero PR comes from. Its iterations are one record each in
`meta.iterations` (katy#324), newest first and never capped, each entry `n`, `hero-pr` (that iteration's PR URL, or
null), `state` (`merged` or `closed`; absent is open), `closed` (a date) and `work-prs` (katy#340: the PRs the
iteration brings in other repos, each a PR URL, listed once), with `meta.current-iteration` naming the
current one: `katy:pr --ensure` and `--attach` write the current entry's `hero-pr`, and `katy:efforts` and `katy:pr`
answer it as `heroPr` and `heroPrUrl` unless it merged, the newest merged entry as `lastPr`. The current entry's
`work-prs` are the count lines under the effort PR's description, one per repo the URLs name, and the PRs a
`--follow-effort` thread follows besides the `hero-pr`; a scope keeps only per-repo settings such as `work-branch`
(scopes' `prs:` are no longer read). The deprecated
`meta.branch` is still read, renamed the next time katy records the PR, and `katy:doctor` warns of it
(`effort-meta:<name>`). The old `meta.iteration`, `meta.hero-pr` and `meta.past-prs` are no longer read or written:
convert a root that keeps them by hand (`katy:doctor` names it, `effort-iterations:<name>`, and never rewrites it;
the close, `--ensure` and `--attach` refuse a root still on them alone, so no root holds two histories).
Heroes that wear katy re-pin the effort kind's schema when they take a katy that changes it (`nosedive crud <root id>
--kind katy:effort`, which `katy:doctor` names as `effort-kind:<name>`). A root holding what `meta.iterations` can't
(a second entry for one iteration, a value or line katy can't read, an entry field the kind doesn't declare, a blank
line inside the list) is never rewritten: the close, `--ensure` and `--attach` refuse it, naming what, so nothing is
dropped. The current effort is
the one the main checkout's branch records to; on the trunk there is none: the hero mode ("Focus on the hero": no effort, no PR, kb cleanup only; `katy:effort hero`, and `main`, its name before katy-rpc 1.26.22, still works), unless
the pilot has an effort of their own whose branch is the trunk, or switched to another pilot's such effort as its helper (the marker names it on the trunk, and it wins over their own): otherwise another pilot's such effort never makes the trunk theirs. Threads
are tagged with an effort (null: the hero) when they start, from the app's `effort` param or the current effort, and katy
moves them with `retag`; `thread` and `status` count New open threads per effort (`newByEffort`;
closed and deleted threads aren't counted). `hero` is reserved, like `state` and `main`: an effort that already took the name is folded into the hero mode (its threads, marker and brain read as the hero's, and `katy:effort hero` is refused while it exists): retire it.

An effort's iteration is a branch `<effort branch>.<n>` (n a positive integer, no leading zero): never force-pushed, it takes
the trunk and the effort's branch by merge, and its mess goes when the effort's hero PR is compacted. A branch that records
to an iteration is in that effort: the mode, `katy:efforts` (its row's `local` and `iteration: {n, branch}`, and the
markdown's "iteration 1 (<effort branch>.1)"), `katy:status`'s `iteration`, Find work and threads read it as the effort,
and `katy:effort <name>` switches to that local branch keeping its upstream (and fetches the iteration). An exact branch
always wins: a branch that is some effort's own branch is never another's iteration. The hero PR still comes from the
effort's branch: `katy:pr` and `--ensure` read and describe that branch on origin, not the iteration's unmerged commits,
and `katy:push` refuses on an iteration (code `iteration`), since it compacts and force-pushes the effort's branch alone
(katy-rpc 1.26.61).

An iteration is whatever reaches the trunk in one PR, with no fixed length. `katy:push --close-iteration`, run from
iteration n, closes it in one flow, its state kept in `.nosedive/local/katy/push.json` between runs:

1. It merges origin's trunk into the iteration (and the effort's branch, when the iteration lacks it), in memory with
   `git merge-tree`, and plans the compaction of the effort's branch as it will be; a conflict, any plan refusal, or
   another worktree recording to the iteration with a dive on deck, uncommitted changes or unpushed commits is refused
   with nothing pushed, as is (the hero's check on) a commit on the iteration core's commit-subjects check refuses. A dry run stops there.
   Then, on the pilot's word (`--request <thread>`, their Close iteration request; without it nothing is pushed,
   `no-word`), it fast-forwards the checkout, pushes the iteration plainly and fast-forwards the effort's branch to it,
   a plain push.
2. It compacts the effort's branch into one commit per bucket, or per feat on a core without the classifier (see `katy:push`; commits the trunk holds under other
   hashes left out, as a rebase drops them) and runs the lease push itself, core's pre-push hook running.
3. Once origin has it (that same run, or the next when describing failed): it realigns, and describes the effort's PR,
   titled mechanically `<effort title>: iteration <n>` (the title is the root's first `#` heading), with the root as its
   description.
4. Run again once the pilot merged that PR (until then it answers `waiting`, changing nothing): it cuts iteration n+1
   from the trunk (with the effort's branch merged in when the PR merged by rebase, so the next close fast-forwards it
   again), commits `root(<effort>): start iteration <n+1>`, which marks the closed iteration's `meta.iterations` entry
   `state: merged` with its `closed` date (its `work-prs` kept), adds `n+1` with `hero-pr: null` and no `work-prs` and
   sets `meta.current-iteration` (any other open entry still naming the merged PR loses it), pushes it plainly, then
   moves the local branch onto it (`git reset --keep`) recording to it, as `push -u` sets. Origin holding n+1 already
   is refused with the commands that take it up. A host that deleted the effort's branch when the PR merged ("delete
   source branch") is fine: the close recreates it at the trunk's merged tip with a plain push and says so in the
   `next` step's notes. Until the PR merged, nothing is recreated. The `next` step answers `brings`, what the closed
   iteration brings: its entry's `work-prs` as the merged root lists them, each `{url, state?}` with its state where
   gh or az told (katy-rpc 1.28.20); a close with `--done`, which cuts nothing, answers them on its `merged` step.

Step 4 carries itself on (katy-rpc 1.28.15): once the close reaches "waiting for the PR to merge" (step 3, and any
`waiting` run after it) it sets a whole-PR watch on the effort PR, as `katy:watch-pr` does, for up to 30 days, its id
kept in push.json as `watch`, so a re-run never sets another (the run answers `watch`, with `existing`, or the `error`
that left it unset: a later run tries again). Its home is the thread the pilot asked for the close in (their newest
`close-iteration-request` for the effort), else a new `Close iteration <n>` thread, and a `pr-watch` note there
(`event: watching`) says so. When the watch ends, `katy:wait` (and `katy:inbox`) hands back a `close-continue` item,
`act: true`, with the effort, iteration, branch, PR and `state`: `merged`, with `command`, the exact
`KATY_CLOSE_CONTINUES=<watch> nosedive katy:push --close-iteration` to run, bound to the watch (a close that no longer
waits on that watch refuses it, `stale`, so an item acted on late never starts closing the next iteration); `closed`
(unmerged), with no command: katy asks the pilot once what to do instead of carrying on (reopen it, then run the close;
drop it, as one run of the close does, answering `closed`; or drop it and start over); or `unknown` (the watch ended
another way, such as dropped), with the command, which checks the PR itself and watches it again while it is open. The
item is not logged: it rides along on what later waits return until push.json shows the close moved past waiting (the
next iteration cut, the effort done, the close dropped). An idle wait ends when it falls due and returns it alone: at
once the first time, then at most once a minute, a closed one never again (`--no-ack` doesn't count). The compaction
reminder lists it too.

If review asks for more, push it to the iteration: the next run, on the pilot's word again, starts the close over with
it, and its lease push replaces the earlier compaction on the effort's branch. Before it answers `waiting` (asking the
pilot to merge), with the hero's check on, it re-checks the effort's branch on origin and refuses (`subjects`) while a
commit there fails core's commit-subjects check. While a close waits for its PR to merge, another push or close
that would overwrite push.json is refused (`pending`). A `--dry-run` during a close says what the next run does.
Only the effort's branch is ever force-pushed (katy's lease push, on the pilot's word); every iteration push is plain.
`katy:pr --ensure` titles an effort's PR `<effort title>: iteration <n>` too, whenever an iteration is known: the one the
checkout records to, else the root's `meta.current-iteration`; with none, the
title names the branch's feats as before.

The PR provider follows origin's raw URL: `gh` for GitHub, `az repos` for Azure DevOps; set `katy:` `pr-provider: gh|az`
in `.nosedive/local/config.yaml` (or `KATY_PR_PROVIDER`) for another host. A missing or logged-out CLI is a status with a
hint. `katy:push` pushes only on the pilot's word: `--request <thread>` names their Push request (or their Wrap up for me
answer), each word authorizing one push; it runs `git push --force-with-lease=…` itself, never `--no-verify`, so core's
pre-push hook and the worn capes' pre-push gates judge it, and it never prints a push command for anyone to run. It
refuses while a landed dive isn't dropped or a dive recorded on the branch is still open (its ref would not survive the
rewrite), and, with the hero's check on, while the branch holds a commit core's commit-subjects check refuses
(`subjects`: a commit pushed with `--no-verify`), naming each with the subject it needs; `katy:pr --ensure` refuses to
describe the PR then too.

Commit subjects katy writes on a hero branch are mechanical (goal mechanical-commit-subjects), buckets by default:
whenever the running core has the commit-subjects functions, `katy:push` and `--close-iteration` compact by bucket,
whatever the hero's setting. On a core without them they compact by feat as before (one commit per feat, root or
KATY.md alone, the commits' own subjects deciding the group; `--gist:<label>` names a group, `feat(<feat>)`,
`root(<scope>)` or `katy`). Refusing commits by subject is the hero's choice: `commit-subjects: { check: mechanical,
branches: [<glob>...] }` in `.nosedive/config.yaml`, a glob matching the branch (never the trunk), which katy reads
itself from the config at the branch's tip. Off (the default, or a branch no glob matches) nothing is re-checked and
`katy:pr --ensure` never refuses. On, the whole branch is re-checked before compacting and before describing the PR,
and a core without the functions is refused, saying to update nosedive. By bucket, the files a commit touches decide
its subject, through core's classifier, never katy's own rules. `katy:push` splits the branch per file into buckets
and writes one commit per bucket in core's order: `root(hero)`, each config root (`root(<root>)`, in `roots:` order),
each feat (`feat(<feat>)`, by first appearance), cape buckets (katy declares `KATY.md`, at any depth, as `katy:`),
`agents:`, `misc:`. The gist after the prefix is `--gist:<bucket> <text>`'s, else the one non-bookkeeping commit's
that fed it, else `update <n> docs`; the body lists the original subjects with their short hashes, then the union of
their sign-offs. The compacted tree must equal the branch's, and (the hero's check on) each commit must be one bucket at its own tree. katy's
own bookkeeping commits follow the rule too: an effort's mint is two commits, `root(hero): list the <name> effort's
root` and `root(<name>): mint the <name> effort`, and its hero-PR record is `root(<name>): record its hero PR <n>`.

PR bodies: every PR katy or its agents open or update carries, in this order, `## Problem` (what hurts, for whom),
`## Value`, `## Spec` (what it does, short) and `## Proof` (it working, naming the head commit), so Value sits near the
top, beside Proof. Value is a few plain lines: what gets better and for whom, the pain it removes (with evidence where there is some) and
the cost of not merging; never the Spec again. It says plainly when the value is low or the PR should be closed, and
every merge ask quotes it. It is required whatever else is true of the PR, a Proof of n/a included: `katy:pr
--ready-check` holds back a PR with no Value (`no Value`) or an empty one (`Value is empty`). On the effort's PR,
Problem and Value go in the root doc, which is its description.

An effort's PR description is its root doc: keep the root under the host's cap (3950 characters on Azure DevOps) by
summarising rather than listing (katy adds the PR counts per repo of the current iteration's `work-prs`, never the PRs or their commits): every open PR or
issue a full link, never `#<n>` shorthand, merged work summarised by theme with no numbers, checkboxes as the work
stands. Over the cap, `--ensure` sends a summary linking the full root instead of cutting it. A hero's CI can hold it there with
`effortDescription` and `checkLength` from katy's `lib/katy/ensure.ts` (the paths below are from katy's checkout):

```ts
import { checkLength, effortDescription } from "./lib/katy/ensure.ts";
import { docUrl, parseOrigin } from "./lib/katy/pr.ts";

const origin = parseOrigin("https://github.com/example-owner/example-hero.git")!;
const body = effortDescription(doc, { root: "efforts/example/root.md", link: (path) => docUrl(origin, "example-branch", path) });
const { length, cap, cut } = checkLength(body, origin.host); // cut > 0: too long by that much
```

Given no `scopes` (one `{ repo, links }` per repo the current iteration's `work-prs` are in), it leaves out the count lines, a few dozen characters a repo; pass them to count those too.

Diagrams in the hero PR (a branch with no effort root): a feat doc's `## Diagram` (a mermaid block) goes under its heading. GitHub renders mermaid;
Azure DevOps doesn't in a PR description, so there `katy:pr --ensure` draws each diagram that survives the cap to a PNG
with mermaid-cli and uploads it to the PR once (a rerun finds it by its source's hash). Without mermaid-cli, a diagram
is a link to its doc.

- `KATY_MMDC`: the mermaid-cli command, `mmdc` by default (`mmdc.cmd` on Windows, run through cmd.exe). It may hold args
  of its own, split without a shell (quotes group words): `KATY_MMDC="npx -y -p @mermaid-js/mermaid-cli mmdc"`.
- `KATY_MMDC_NO_SANDBOX=1`: runs its Chromium without the sandbox, for CI or a VM that can't give it one. Off by
  default; leave it off on a desktop.

## Quality assessment

Every 14 days katy can assess whether relying on it improves the hero's implementation repos, against a pre-katy
baseline from their own history: a hero analyzes itself in a way engineers are not good at doing of themselves. It is
opt-in: a hero turns it on with a
`## Quality assessment` section in its root KATY.md, committed to the trunk, whose list items are the assessment's
parameters, each optional:

```markdown
## Quality assessment

- **Repos**: app, api
- **Adopted**: 2026-11-01
- **Cadence**: 14d
- **Reports to**: quality
- **Budget**: 8m

### Reports
```

- **Repos**: repo docs' names or ids, comma-separated. Left out, every repo doc with an origin but the hero's own and its
  capes'. Name them: a hero with many repo docs otherwise reads them all.
- **Adopted**: the day pilots began relying on katy (YYYY-MM-DD): the baseline is the 90 days before it. Left out, the
  newest assessment's, else the first commit of the hero's `katy` repo doc or KATY.md.
- **Cadence**: how often it is due (`14d`, `2w`; default 14 days).
- **Reports to**: the branch reports land on, or an effort's name for its branch (such as a perpetual effort `quality`).
  Left out, the trunk.
- **Budget**: the pull's time budget (`8m` by default, `20m`, `1h`).
- **Reports**: katy's, not yours: each report's commit adds its dated link, newest first, to the section on the target
  branch. The trunk's section is the config; the links live where the reports live (with the trunk as the target, one
  commit holds both).

The section is the level-2 heading `## Quality assessment`, up to the next level-1 or level-2 heading. Keys may be bold or not, in any case; a value katy can't read is a warning in `due` and its default stands. A section only in the checkout (not yet on the trunk) drives the pull, but `--write` never copies it to another branch. The section
is configuration, not rules: the rules fold leaves it out, so a report link landing re-asks no rule. With no section,
`due` lists no assessment and `katy:assess` refuses (code `opt-in`) with this template.

`katy:onboard` and `katy:status` answer `due` from git alone (no fetch, no polling): the `assessment` item is due when
the target branch's and the trunk's fetched tips and HEAD hold no `katy:assessment` doc, or the newest is `Cadence` old.
It also carries `target` (the branch, the effort it is, and whether it is fetched), `reports` (the target branch's
Reports list, read with `git show`, no checkout) and `performance`: the last report's headline numbers (merged PRs;
reverts, fix PRs and PR CI catches per 100 merged; trunk hours red; recommendations overruled; each this period and the
baseline per 14 days, from its `meta.headline`) and each one's trend across the listed reports, oldest first, said
better, worse or flat against the baseline. Katy reflects on it each session.

- `katy:assess` is the pull, a script: per repo, merged PRs, trunk CI and PR CI through `gh` (GitHub) or `az` (Azure
  DevOps, with each PR's threads through `az devops invoke`, cached as counts), the hero's history and katy's log; for
  the 90-day baseline and each 14-day window since: reverts, fix and follow-up fix PRs, trunk failures, red spells and
  hours red, review rounds and reviewer comments per PR, PR CI catches, open-to-merge and plan-to-merge hours, and the
  pilot's corrections of katy (overruled recommendations, denied approvals, declined proposals, retracts). A repo it
  can't read is listed under `unread` with the fix; the rest are still assessed. The report says only a fixed reason for
  each (never an origin, a URL or a CLI's message), and a run list at its cap reads n/a for the windows it cut. It says
  on stderr what it reads (each repo, each slice; stdout stays one line of JSON), reads three repos at a time, and stops
  at the budget: a repo it didn't start is unread (`budget`), a slice it didn't read reads n/a, and the pull and its
  report are marked `partial`.
- `katy:assess --write <file>` takes katy's findings, refuses them if they hold anything but prose, counts and links to
  the assessed repos and the hero's own (a secret-like string, links included, an email, code, a quote, another link of
  any scheme), and commits the report doc, `root(hero): quality report <from>..<to>`, with its link in the target
  branch's KATY.md, on origin's target branch with git plumbing: the pilot's checkout is untouched, the push never
  forced, retried once on a moved branch. A missing target branch is made from the trunk's tip by the same plain push.
  The trunk itself is never pushed: for it (the default target) the report goes on `nosedive/katy/assess/<day>` and
  katy opens its draft PR into the trunk, merged as the trunk's branch policy says (a hero whose trunk refuses direct
  pushes may take rebase and fast-forward only).
  Once per period: when the target (or the trunk, or a report branch whose PR hasn't merged) already holds an assessment under one cadence old (an earlier run's,
  another machine's), it writes nothing and names that one.
- The report is for anyone who sees the commit; katy brings its findings to the pilot. Reading Azure DevOps repos needs
  `az login` with access to their PRs and pipelines and `az extension add -n azure-devops`; GitHub repos need `gh auth
  login` with read access.

## Hook mode: what an app sends and katy hears

Each app-side command above queues an item for katy's next hook-mode `wait`, even while no katy is connected, and
`wait` hands them over in order: `message` (with `thread`, `images` as absolute paths, `command`), `answer`, `retract`,
`thread` (closed, reopened, deleted by the pilot), `request` (close, find-work, find-work-approve, find-work-decline,
push), `roster` (hired, fired), `effort` and `approval`. An item is `queued`, then `delivered` (a wait handed it over),
then `heard` once katy acks it (a plain `katy:wait` does, in the step that hands the item over, katy-rpc 1.26.8; else `katy:ack`, or `say --reply-to` for a message, which also marks it `answered`, or a
request, answered in its thread, katy-rpc 1.5.0, or the pilot's answer to katy's options, katy-rpc 1.8.1). One
delivered and never acked (a `--no-ack` wait) is handed over again, `redelivered: true`, after katy reconnects. An item
a plain wait returned is not: if katy's session dies after it, `katy:thread` still holds it, `heard` with no reply from
katy (`answered`). `withdraw` works until a
message is heard. `thread` shows every thread's state (open, resolved, deleted, checking, new) and every item's status.
Writes to the log take a lock (`.nosedive/local/katy/log.lock`); deleting a thread rewrites the log without it. The lock
is held briefly: a write reads and folds the log before it takes the lock, and under it reads only what was appended
meanwhile (a process keeps what it read, so a read parses only the new lines); a plain append reads nothing. A thread
delete writes the new log first, from the whole log read afresh, and renames it in place under the lock only over that
very file (inode, length, mtime and ctime checked just before), else makes it again there, so a rewrite never loses an
append; a rewrite sweeps the temp files of a process that died before its rename. The lock names its owner (`owner`:
pid and token), and its holder keeps it fresh while it works: a waiter takes it aside only when its owner's process is
gone or it went untouched for 10 s, and puts back one it finds was not the stale lock it looked at. The lock is fair, so
a writer is never starved by others that keep taking it: a process's own calls take it in the order they joined its
line (a call that reads the log first joins once its read is done), and among processes the one that began waiting
first goes first, by a ticket it keeps in `.nosedive/local/katy/log.queue` while it waits (a ticket whose process is
gone, or untouched for 10 s, is swept; only regular files named as tickets count, and a `log.queue` that isn't a real
directory is left alone). A reader's try that never waits is refused `busy` while the lock is held or others wait. A
waiter is refused `busy` (503) only when the lock stood still for 10 s, no holder letting go; a line that keeps moving
is waited out. The refusal says who held the lock and for how long, and how many other processes waited.
`npm run stress` runs the lock and concurrency tests as parallel copies, for rounds, and prints each file's failure
rate (at most 32 test processes at once).

## Subagents: the roster

Katy orchestrates and stays responsive; subagents do the work. A harness permission prompt (or a hook waiting on an app's
approval card) blocks the session that raised it until the pilot answers it, so katy's own session never runs a command
that can prompt (the playbook's **Never block on a prompt**, both modes): it runs only any `katy:` command, and
nosedive's own bookkeeping actions the hero's allow rules cover (`pass --turn`, `pack`), except `state compact`, `land`
and `bail`, plus reads, `git fetch`, `status`, `log` and `diff`, and status actions, and hands a land, a bail, a
merge, a force push, a delete, killing a process, a guarded abort or starting a difit to a short-lived subagent briefed
with the exact command and the pilot's quoted word; only that subagent waits on the prompt. Its `katy:` commands stay
prompt-free only while the hero's allow rules cover `npx -y nosedive@dev *` and `KATY_SESSION=* npx -y nosedive@dev *`:
`katy:hook install` adds only the `state compact` ask rule, so add those allow rules yourself. In hook mode katy asks the pilot through the app (`katy:ask`), never the
harness's question dialog. The pilot's roster is `katy: { subagents: [...] }`
in the hero's `.nosedive/local/config.yaml` (a missing one gets 4 random `first-last` names; `concurrent-subagents` is no
longer read). A roster under the deprecated `orchestrator:` key is moved under `katy:` on first read with the same names
(and `subagents-limit`), and the old key is left as it is, unused while `katy.subagents` has names (an empty `katy: { subagents: [] }` counts as missing, so the old list moves again). Who works where is each worktree's own git config, set by `katy:agent` with `git config --worktree`:
`nosedive.agent`, `nosedive.agentSince`, `nosedive.feat`, `nosedive.dive` and `nosedive.pr`. That needs
`extensions.worktreeConfig` on in the hero, which katy never sets. Work outside the hero (any git work tree: a cape clone,
a dock) is recorded in the main checkout's `.nosedive/local/katy/agents.json` instead, with its repo (origin URL), branch
and PR, and needs no worktreeConfig. One agent per worktree; a feat may have several worktrees, so several agents.
`katy:agent` on the work tree a name already has keeps its `agentSince` while the name's subagent runs; with none
running (it finished) it is the name's next work, so its time is now.

**Agent hooks (Claude Code).** Registration is mechanical (goal katy-agent-hooks), so the pilot's pool shows every subagent katy starts, with or without a worktree yet:

- `katy:hook agent-start`, `PreToolUse` on the Agent tool (matcher `Agent|Task`): only for the session katy's claim
  names; a subagent's own call (it carries `agent_id`) is only noted, so its subagent takes no name. Katy's call holds a roster name for the new
  subagent, the one the brief gives ("You are <name>"), else the roster name its description opens with ("<name>: <task>"),
  else the first idle one, busy with the call's description and type,
  in `.nosedive/local/katy/started.json` (under a lock: parallel calls get different names), and tells katy who it is.
  It never changes the call's input: in auto mode Claude Code denies an Agent call a hook changed. With every name busy
  it denies, `roster full: <name> (<what it does>), ...`; with `katy: { subagents-limit: soft }` it warns and
  the subagent runs unnamed. While the pilot's presence is Rest (`stop`) it denies. It first notes the model katy's transcript
  shows, then denies work for a KnowBoss repo on a model that isn't approved (`unapproved-model`,
  [Approved models for KnowBoss repos](#approved-models-for-knowboss-repos)), then on a setup katy hasn't been tested
  on that the pilot hasn't said yes to (`untested-setup`), so a model switched in this turn is caught before the
  subagent starts. A hold no subagent took in 10 minutes (its
  call was denied or failed) is dropped, and a bound one whose subagent Claude Code's meta file marks `finished` with no
  write to its transcript since, or whose transcript went quiet for an hour (its stop never came: a session that
  started before the stop hook was installed); a dropped one is remembered for a resume. PreToolUse runs before Claude Code's own permission check: a call refused after it (a deny rule, the
  classifier, the pilot's no) gets an error result (`is_error: true`) in katy's transcript, and the next agent hook
  drops its hold (a background launch's own result is no error, so it keeps its hold), so its
  name is free and its task never passes to the next subagent. A roster-full deny names `katy:agent <name> --done` for
  a name held by a subagent no longer running. Claude Code shows katy the hook's note beside the call's result: for a foreground subagent, once done.
- `katy:hook agent-brief`, `SubagentStart`: in call order, a subagent's own noted call takes its subagent (no name), and
  katy's oldest untaken hold of that agent type is bound to the subagent's `agent_id` and tells the subagent (its `additionalContext`, before its first prompt) "You are <name>, a
  katy subagent ...", with the `katy:agent <name> --worktree <path> [--pr <url>]` line to run once its clone exists, the
  command rules, and, while an effort is current, the `--at` it mints new docs with (`--at <effort root quid>`, first on
  nosedive's line; nothing in the hero mode). The command rules (katy-rpc 1.26.40): one plain command per tool call,
  never a compound command (no `;`, `&&`, `||`, pipes, commands split over several lines, `$(…)` or backtick
  substitution, or a trailing `&`; no `cd`, `VAR=…;` prefixes or shell functions), with literal paths; no shell variables or
  stray `NAME=` assignments (a literal env prefix the brief gives is fine); no wrapper (such as `timeout`) between an
  env prefix and the command; no `git stash` in a worktree that shares its repository; push only with an explicit
  refspec (`git -C <path> push origin HEAD:refs/heads/<branch>`), never a bare `git push`; a guarded command (push, land, merge, delete, kill, …) only as the brief gives it, with the pilot's word quoted, never retried once denied. A subagent of
  katy's session that takes no name (a subagent's own, one unnamed under a soft limit) is told the command rules alone
  (and the `--at`); a resumed one whose earlier name another holds or works under is told so too: "Your earlier name
  <name> now works elsewhere: don't run katy:agent under it, and never --done it." (why `name-elsewhere`). A
  resumed subagent gets its released name back, before any new hold, while no other subagent held it since and the name
  is idle or katy placed it again since its release (`katy:agent <name> --worktree` before the resume); its cards name it by the same rule. Internal agents (an empty
  `agent_type`) get nothing. SubagentStart carries no `tool_use_id`; where Claude Code's `agent-<id>.meta.json` beside
  the subagent's transcript names its Agent call (`toolUseId`), that call's hold is its own whatever type it was held
  as; with no meta file yet (Claude Code writes it after the hook), a background call's launch result in katy's
  transcript names it. With neither, parallel subagents of one type are bound in call order as a guess, never sharing
  a name: each is told the other names it could be, so the name its brief gives it wins; a subagent whose own call is
  known takes its hold back from a guess; and once the meta files are written, every agent hook moves each guessed
  subagent to its own call's hold, name and task, so its stop releases, and its resume gets back, the right name.
  A new call takes a name released in the last 3 minutes (its old subagent's report may still be arriving) only when no
  other is idle, the one released longest ago first; a brief that asks for it gets it at once. Where it says the subagent was spawned
  by katy's session itself (`spawnDepth: 1`) and no hold names it (agent-start wasn't loaded yet, or ran for another
  type), it takes the roster name its description opens with (one `katy:agent` gave a worktree first too, as
  agent-start does), else the first idle one, so a running subagent never
  shows idle; one spawned by a subagent (`spawnDepth` 2 or more) takes none. A brief line `Your worktree: <absolute
  path>` (what is in backticks, else the rest of the line) gives the name that work tree as `katy:agent <name>
  --worktree` would, when the path is a work tree no other agent has; a bare `Worktree:` line gives none, even in a
  brief that names the subagent, since a reviewer's brief names the worktree of the work it reviews. A name whose
  subagent the meta file marks `finished` (marked since its hold began, so a resume's first-run mark doesn't count) is
  free and taken off its worktree too, so a resumed subagent gets it back and can be placed again; a worktree the name
  was given after that mark stays its, and the name stays busy there (no resume takes it).
- `katy:hook agent-stop`, `SubagentStop`: whatever session holds katy's claim now, releases the name bound to the subagent's `agent_id` (else its Agent call, from
  Claude Code's `agent-<id>.meta.json` beside its transcript), its hold and any worktree `katy:agent` gave it. When
  its own prune just freed that hold (the meta file was marked `finished` first), the prune has done the release, and
  nothing more is released by name, so a hold another subagent took of the name meanwhile stays its; in Stop, its
  report is still recorded and the wind-down still steps. A subagent that stops with background work of its own
  still running is waiting, not done (katy-rpc 1.27.5): SubagentStop's `background_tasks` lists the running and
  pending background work (checked on Claude Code 2.1.321), and a task is the subagent's own only when one of its own
  tool calls launched it: the result of a tool call in its own transcript says "running in background with ID: <id>"
  or "moved to the background (ID: <id>", or its `toolUseResult` names the id (the list may hold work other agents of
  the session started, and a mere mention of an id never counts). That is decided first, under started.json's lock
  and before any prune, so a meta file marked `finished` before the stop never frees the name or its worktree. Its
  hold and worktree stay, waiting on the tasks' descriptions (never their command lines), even once the meta file
  says `finished`; in Stop its report waits too. Claude Code resumes it when that work ends. Prints
  nothing: SubagentStop output would keep the subagent running.
- `katy:agents` shows each held name's `started` (description, type, `agentId`, since), `full` when every name is busy
  (an app says the roster is full rather than show nothing), and flags one busy over 5 minutes
  with no worktree as `unplaced`; `katy:status` lists those as `unplacedAgents`. `katy:asker` names a subagent by its
  held name when its `agent_id` is given. Without these hooks (another harness), `katy:agent` and `--done` work as
  before.

**Waiting (katy-rpc 1.27.5).** An agent with background work of its own (a VM or dev environment booting, a CI run it
watches, a long test) that ends its turn to be woken when the work is done is waiting, a third state beside busy and
idle: `katy:agents` shows `waiting: { what, since }` on it, and it stays busy, so find work (`busy`, "<name> is waiting
on <what> ...") and the agent hooks never hand its slot to anyone else. Katy's agent-stop hook sets it (above), and an
agent sets it itself with `katy:agent <name> --waiting "<what>"` (any harness; the name must be busy, held or placed,
else `idle`; a held subagent's own words win over the tasks' descriptions when it then stops). The wait ends with the
agent's next activity (for a held subagent, a write to its transcript after its stop; for a name only placed, its
worktree's activity), its next stop with nothing of its own running (released, as ever), `--done`, or the waiting
timeout: 30 minutes unless the pilot's `.nosedive/local/KATY.md` says `- **Waiting timeout**: <duration>`. Past it the
agent turns idle, its hold dropped (remembered, so a resume gets the name back) and its worktree released, and
`katy:agents` notes `staleWait: { agent, what, since, at }` on it for a day. Waits live in started.json (`waits`,
`staleWaits`).

### Leftover worktrees: katy:worktrees --audit

Subagents leave clones and worktrees behind. Before cleaning them up, review them with `katy:worktrees --audit`: one
read-only pass (no fetch, push, delete or config write; git runs with `GIT_OPTIONAL_LOCKS=0` and
`GIT_NO_LAZY_FETCH=1`) over every directory and
loose file under `~/.nosedive/worktrees`, every hero worktree under `.nosedive/local/feats/`, every other hero
worktree `git worktree list` names, and any directory named on the command line: `katy:worktrees /home/me/scratch
/tmp --audit` reads each named folder of clones as it reads `~/.nosedive/worktrees` (its directories and loose files
each a row, `<folder>/<name>`; a directory in it that holds clones is opened too, two levels down), a named work tree
as one row, and refuses a directory that isn't there. At a shell it prints the totals (with the caveat that unpushed counts are only as
fresh as the last fetch), a table with one row per entry, and the removal commands in order; `--json` (and `katy:rpc`)
answers the same rows as JSON (`--json` leaves the table's `markdown` out). Each row has:

- its repo and branch, or `detached <sha>`, with ahead/behind its upstream and a note when there is none or it is gone;
- its kind: a hero worktree, a standalone clone, a cache worktree (a worktree of a git dir of its own, such as
  `~/.nosedive/cache/...git`, with that git dir), or a worktree of another clone;
- its changes: staged, modified, untracked and conflicted counts; ignored files that may hold work (a `.env`, notes a
  global ignore hides; known build dirs such as `node_modules`, `dist`, `build`, `.next`, `coverage`, `.turbo` and
  `target` left out); a standalone clone's stashes and submodules; and a rebase, merge, cherry-pick, revert, bisect or
  sequencer in progress;
- its last activity: the latest of HEAD's commit, a change to HEAD, the index or the reflog, and the changed, untracked
  or ignored files' mtimes (a directory that is no work tree, or a loose file: the newest mtime under it);
- the git reads that failed, if any (a broken ref, a corrupt repo): such a row is never called clean;
- its unpushed commits, against the remote refs as last fetched: a hero (or any shared) worktree's `HEAD --not
  --remotes`, a clone's `HEAD --branches --not --remotes`; each marked when a patch-equivalent commit is on its upstream
  or the trunk (`--cherry-mark`, as `git cherry`), and when it is nosedive's bookkeeping (`pass:`, `seed:`, `jump(`...),
  which is local-only and never pushed;
- its PR: the one from its branch in any state, into any target, from the PR provider for its own origin (gh or az;
  the hero's honours `katy: pr-provider:`): an open one first, else the newest, with the head the host has for it; a
  PR checked out under a local name with no upstream takes the PR of an `origin/` branch whose tip is its HEAD; and a
  clean copy whose work would read as merely pushed or unpushed, with no open PR, takes the merged PR whose head is
  exactly its HEAD, pushed under any branch name: its own name's PR when that PR's head is HEAD, else one lookup by
  HEAD's full sha on its GitHub origin (`gh api repos/<owner>/<repo>/commits/<sha>/pulls`, REST, not the search API's
  tighter rate limit; cached per run, 10 s at most, and an origin that can't answer is asked no more that run). HEAD's
  commits then count as upstream (the PR's head has them), unless another branch of the clone holds commits HEAD
  lacks. Offline, without gh, or on Azure DevOps (no such lookup), the row stays as it was;
- where its work stands (`landed`), which unpushed counts alone can't say, with the evidence: **unpushed** (commits no
  remote has); **merged** (its PR merged, or every commit of it on `origin/<trunk>` as last fetched, patch-equivalents
  counting, as after a squash); **superseded** (its PR closed unmerged, its open PR's head is another commit than this
  copy's, as after a rebase pushed from elsewhere, or its upstream moved on past it); or merely **pushed** (on a remote
  ref, but none of those: this copy may be the work's latest). A PR speaks for a copy only when its head holds all of
  the copy's work: commits its head lacks (a branch name reused after a merge) are merely pushed;
- the roster name working in it (`katy:agents`: a worktree's `nosedive.agent`, or a record in `agents.json`);
- its verdict and a one-line reason, the first rule that matches:
  - **KEEP**: an agent works in it, its PR is open (and has not moved past this copy), it is the git dir behind a
    worktree that isn't SAFE, or it is a loose file of a kept entry;
  - **CHECK**: a git read failed ("couldn't read: ..."), an operation is in progress, it has unpushed commits with no
    upstream equivalent, stashes, uncommitted changes and no agent, ignored files that may hold work, or submodules,
    its PR state is unknown (the CLI can't say), it was active within the last hour ("recently active": an agent may
    work in it before registering), it is no git work tree, or it is a loose file in a folder named on the command line
    (a name's prefix doesn't make a file the clone's there);
  - **SAFE**: clean, with nothing unpushed (or only what is already upstream), and its PR merged ("merged at this
    HEAD" when the PR's head is exactly its HEAD) or abandoned, or no PR
    on the trunk or a detached head already upstream, or its work merged or superseded; or a hero worktree whose
    directory is gone (`git worktree prune --verbose`, which prunes every such record and names each). Work merely pushed is CHECK ("pushed, not merged"), as is anything else
    (a branch with no PR).
- for a SAFE row, the command that removes it: `git -C <owner> worktree remove <path>` for a worktree (through the
  hero, the cache or the clone it belongs to), `rm -rf <path>` for a clone, `rm <path>` for a loose file. A worktree
  comes before the clone that backs it.

A loose file belongs to the entry whose name it starts with (`<entry>.pr.md`, `<entry>-issue.md`). Removing stays a
separate step the pilot approves: katy shows them the table, and a CHECK row is looked at, never removed as is.

## Approvals: the harness's prompts, routed to brij

A pilot running several agents gets a stream of permission prompts in the harness's terminal. With katy's permission
hook installed, each prompt Claude Code is already about to raise also becomes a card on brij's page, and the pilot answers
it in either place: the terminal's dialog shows alongside the card, and whichever answers first resolves the prompt.

**What it is: a prompt router.** It changes where the pilot can answer a prompt, never whether one is raised. **`ask`
rules included:** a prompt raised by the pilot's own `ask` rules (the project's or the user's Claude Code settings) is
routed like any other, so while brij qualifies (below) an `ask` rule's prompt can be answered in the app. **What it is
not: a security boundary** against anything that runs as the pilot. A process with the pilot's file access can write the
card files, brij's `serve.json` and its rpc slot, run its own `katy:rpc --app brij`, or drive brij's page, and so
impersonate brij and answer a prompt, an `ask` rule's included, for its own call. **The hard limits are elsewhere, and
only these:** Claude Code's `deny` rules, which refuse a call outright (it never prompts, so it never becomes a card), and
server-side branch protection on the trunk, which no local process can get around. Keep both.

- `katy:hook permission`, Claude Code's `PermissionRequest` (matcher `*`, timeout 600 s): it runs only when the harness
  is about to prompt, so whatever the allow list, the permission mode or the classifier already allows never reaches it.
  While brij is **qualified** (below), katy records a card (`.nosedive/local/katy/approvals/<id>.json`: who asks, what,
  where, its feat and dive, the pilot's `ask` rule it looks like, and its grade when the pilot grades), brij shows it (the
  rpc's `approvals` event), and the hook waits for the pilot's Allow or Deny there, then answers
  `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}`, or `deny` with a
  `message` telling the agent not to retry. No brij, any failure, or a call over 8000 characters (a card wouldn't show all
  of it): it prints nothing, and the terminal's dialog stays the only place to answer. When the harness or the terminal
  answers first (the hook is stopped), the CLI entry expires the card at once.
- **No answer in time never strands an agent** (katy-rpc 1.28.19). When a card's wait runs out unanswered, the hook
  answers `deny`, its `message` telling the agent the pilot hasn't answered yet, to stop at a safe point and report, and
  that Katy has kept its ask: never a fallback to a terminal prompt no one is watching, even when the card file can't
  be read at the deadline (the hook keeps the call it holds). Katy keeps the ask as an Allow/Deny Decide ("`<agent>`
  wants to run `` `<command>` ``", with the tool, cwd and the call in full; the question carries them and the card's
  digest, and the recommendation the card ended with, named Katy's only when katy's session made it) in the card's
  feat's thread when that feat has exactly one open thread, else in a standing "Approvals that ran out of time"
  thread. Only the pilot answers it: katy's own session is refused `not-pilot` on it (`katy:answer`, `katy:settle`; a
  stray `KATY_TOKEN` that is no running app's changes nothing), `katy:import` never answers it, and a close's
  follow-up of it keeps it as it is (call, Allow and Deny, and its mark). The pilot's
  pick comes back on katy's wait as an `approval-retry` item in place of the plain answer: `allow`, have the agent
  re-run exactly that call (it raises a fresh card); `deny`, drop it. It comes back on later waits (at once the first
  time, then each at most once a minute, whatever else a wait carries) and in the compaction reminder until katy
  replies to the pilot's answer (`katy:say --reply-to <answer>`), or the thread is deleted. Nothing here allows a
  call: only a card's own signed decision does.
- Who asks: `katy:asker`, from the hook's `session_id`, `agent_id`, `agent_type` and `cwd`, so a subagent's call names
  the subagent. A card made by `katy:approval-request` (a plain command) says "an unverified caller", names no agent,
  feat or dive, and never allows itself; the agent's own `description` is shown after katy's note, as "The agent says: ...".
- **Only brij approves.** A qualified app is brij and nothing else (any other app, whatever its name, never is): running
  (its `serve.json`, pid alive), its named `katy:rpc` holding its slot with brij's pid as its app pid (`KATY_APP_PID`),
  and a page open to show cards (`hello` with `approvals: true`; `false` when the last page closes). Katy doesn't check
  that the pid in `serve.json` is the process listening on brij's port.
- **Signed decisions, bound to the card the hook made.** brij's rpc makes an Ed25519 key in memory; its public half goes
  in its slot with that hello. `approval-decide` (only over brij's rpc) first computes the card's digest again from the
  tool, cwd and command it shows and refuses a mismatch (`changed`: nothing is signed; the digest covers the tool, cwd and
  command, not the card's summary, asker or hint, which are labels: read the command), then signs the card's id, the outcome, its expiry and that digest. The waiting hook verifies the signature
  with the key it read from the slot when it made the card, over its own card id, its own expiry and the digest it
  computed from its own stdin, never the file's. A card file edited to say `allow`, a decided card copied over a new one,
  a decision copied from another card, or a card changed before or after signing is no answer. `approval-wait` does the
  same with what `approval-request` answered (`expect`: `digest`, `expiresAt`, `keyId`).
- **brij going away leaves the terminal as the only place to answer, at once.** When brij's last page closes (brij waits 3 s, so a reload doesn't count),
  brij's rpc ends the cards made for its key (`page-closed`); when its rpc ends, the same (`app-gone`); and the waiting
  hook checks every 2 s that brij is still qualified with the key it made the card for. A restarted rpc has a new key, so
  on start it ends every card still waiting for an old one (`stale`) and tells brij once ("brij restarted: ... went back
  to the terminal"), which shows it. Either way the terminal's dialog, open alongside the card all along, is then the only place to answer.
- **Settings**, in the pilot's `.nosedive/local/KATY.md`, each optional:

      - **Approve wait**: 5m          how long a card waits on brij before its agent is told to stop (5 s to 500 s; default 5 min)
      - **Risk grade**: on            katy grades each card low, mid or high, shown on it (default off)
      - **Risk grader**: <command>    an independent grader too: reads the call's JSON on stdin, prints low, mid or high

  The approve wait is settable from brij too (katy-rpc 1.28.19, `katy:approve-wait <seconds>`, the pilot's only, as
  `katy:approval-review` is): it is kept in `.nosedive/local/config.yaml` as `katy: { approve-wait: <seconds> }` and,
  when there, wins over KATY.md's line. `katy:approve-wait` reads it, with its `source` (`setting`, `katy-md` or `default`).

  The grade is an advisory label on the card and nothing more: no grade ever allows a card, so the pilot always answers
  it. (Auto-allowing low-risk cards is deferred to a later change; an older `Auto-allow low after` setting is ignored.)
  How katy grades: read-only tools low; a Bash command low only when it is one plain command with no shell syntax at
  all (no `;`, `|`, `&`, redirection, substitution, quote, escape, glob or variable) whose name and arguments only read
  (a git read's or `tree`'s flags are allow-listed, so one katy doesn't know, such as `git grep -O`, `git fetch
  --upload-pack`, `git log --output` or `tree -o`, leaves it mid); a short list (`sudo`, `curl`, `rm -r`, `git push`, `gh pr merge`, `az`, ...) high; everything else mid. Katy doesn't parse
  shell. With a grader, the riskiest of the two; a grader that fails, or whose whole output isn't one grade, counts as
  high. The `ask` rule a card shows is a label too: katy reads the project's and the user's `permissions.ask` loosely (a
  rule for the tool with no specifier, any specifier on another tool than Bash, or a Bash rule whose literal parts all
  appear in the command with quotes removed), so it errs towards "matched".
- **katy's recommendation** (katy-rpc 1.26.48). katy's own session knows what it asked each agent to do, so it advises
  the pilot on each card. A card made for brij's key is queued for katy's next wait as an `approval-request` (`approval`,
  `expiresAt`, `tool`, `summary`, `command`, `cwd`, `asker`, `askerShort`, `askerKind`, `agent`, `askRule`, `feat`,
  `dive`, `via` and a `note` saying what to do; a wait drops one whose card is past its expiry). katy answers it before
  other work with `katy:approval-recommend <session> <approval> approve|deny|ask "<reason>" [--rule <rule>]`: the
  reason one line naming what the command does against what katy asked that agent to do (saying so when katy itself
  asks), the rule the `ask` rule that really applies. The card then carries `recommendation`, `reason`, `rule`,
  `recommendedAt`, `recommendedBy` and `recommender` (null until katy recommends), brij's rpc sends the `approvals` event again, and brij shows it under
  the command. **Advisory only**: it changes nothing a decision is bound to, so an `approve` never allows a card and a
  `deny` never denies one; only the pilot's own Approve or Deny counts. The command refuses any session but katy's
  claimed one (`not-katy`), but a subagent shares katy's session id, and there is no real authentication between
  processes that run as the pilot. So the card says **who recommended**, as far as katy can tell: `recommendedBy` is
  `katy` only when katy's own session (no subagent) ran `approval-recommend` from the CLI and `katy:hook katy-only`
  saw that call name the card first; anything else is `unverified`, and brij shows it so. `recommender` keeps the
  writer (`via` cli or rpc, the session, and a subagent's `agentId` when the hook saw one). `katy:hook katy-only`
  (PreToolUse on Bash, one hook limited by one `if` to calls naming a katy command) is a guard against an honest
  subagent's mistake, not a boundary: it reads the command's text, so it denies a subagent's plain
  `approval-recommend`, and its `katy:wait` or `katy:inbox` in katy's own session, but quoting, a script,
  `katy:rpc`'s stdin or a write to katy's files gets around it (and such a recommendation shows `unverified`). The
  first recommendation on a card stands: a later one is refused `already-recommended`, answering the card's own
  `recommendation`, `reason`, `rule`, `recommendedAt` and `recommendedBy` in `details`, so the advice the pilot is
  reading never changes under them; when katy meets one it never made, it tells the pilot in the thread. A decided
  card is refused `already`, an ended one `expired`. Every field of an `approval-request` but `approval` and
  `expiresAt` is the asker's data, and katy never recommends `approve` on an `unverified` asker. With no
  recommendation, the card shows as before.
- **Approval review** (katy-rpc 1.28.12): katy's recommendation on every card, made mechanical, so a card katy missed
  (most often across a compaction) never sits in brij with no advice until it expires. The pilot's setting, on by
  default, is `katy: { approval-review: on|off }` in `.nosedive/local/config.yaml`, set from brij's toggle or by
  `katy:approval-review on|off` (never katy's own session). While on, katy's wait marks each card's `approval-request`
  `review: true`, with `recommend`, the `katy:approval-recommend` command for that card to fill in; a card still
  pending with no recommendation comes back on later waits (`redelivered: true`, one item per card per wait) until katy
  recommends, the pilot decides or it expires. Each card comes back at most once a minute: a wait ends when the next
  such card falls due and returns only the cards due, so an ignored card can't flood katy and a long wait never sleeps
  past one. After a compaction, `katy:hook session-start` lists the
  pending cards with no recommendation and their commands. While off, cards reach katy's wait as before and nothing
  asks. `katy:status` and `katy:approval-review` carry `approvalReview` (`on`, and each pending card's `reviewed`), and
  brij's `approvals` event carries `approvalReview` and each card's `reviewed`, sent again when the setting changes.
- At most 20 cards wait at once (`too-many`).
- **Other harnesses**: `katy:approval-request` records a card for a call (unverified), `katy:approval-wait` waits on it
  with the `expect` it answered, and the harness answers from the card's `state` (`allow`, `deny`, else its own prompt).

## Apps: katy over JSON (katy-rpc 1.28.18)

The conversation is katy's: every app (brij, helm, another cape) shows it and adds to it through `katy:rpc`, and keeps
only its own UI state (layout, drafts, per-device seen) in its own folder, such as `.nosedive/local/brij/`. Several apps
can show one conversation at once. This is a public contract, versioned semver-style (`RPC_VERSION` in
[`lib/katy/rpc.ts`](lib/katy/rpc.ts)): a new command, param or field is a minor; anything an app built for this version
could break on is a major.

Start one rpc per app, named, with the major it was built for:

```sh
nosedive katy:rpc --app brij --protocol 1
```

- A second rpc for the same app in the same hero is refused (`{"event":"refused","code":"rpc-running"}`, exit 1): use
  the running one. It records itself in `.nosedive/local/katy/rpc/<app>.json` while it runs.
- An app started through a launcher (`npx`, a shell) passes its own pid as `KATY_APP_PID`: the rpc's parent is then the
  launcher, which may outlive the app. The rpc records it in its slot as `appPid`.
- It ends when its stdin ends, when the process that started it is gone, or when its app (`KATY_APP_PID`) is gone, so an
  app that exits, even killed, leaves no rpc behind. A slot whose rpc is gone, or whose `appPid` is, is stale: the
  app's next rpc takes it over instead of being refused. Such a slot's token and writes stop counting too. The rpc takes
  `KATY_APP_PID` out of its environment once read, so nothing it starts inherits it.
- A state save over the rpc (`save-state`, `state save`) runs to its end through a SIGTERM, SIGINT or SIGHUP, as an
  effort switch does, so an app stopping never cuts the push of the pilot's state ref short: its git runs in a process
  group of its own (an app's group-wide signal can't reach it), each call with a 6 s deadline
  (`KATY_SAVE_GIT_TIMEOUT_MS`), and the shield lifts then anyway, so a stalled push never holds a stop past it. Known follow-up: since that push runs
  in its own process group, an rpc killed mid-save (past the deadline, or SIGKILL) can leave the push running after katy
  has exited; it holds no lock, and at worst the remote's state ref ends up ahead of what katy last reported.
- Another major is refused before anything is served: `{"event":"refused","code":"version","error"}`, exit 1. An app
  can also ask in band: `{"id":1,"method":"hello","params":{"version":"1"}}` answers `{"protocol","version"}` or fails
  with code `version`.
- A missing katy cape is not a missing katy session: `nosedive katy:rpc` itself fails (nosedive prints that there is no
  cape or action `katy`, exit 1, no `ready` line) when the hero doesn't wear katy, while a hero with no katy session
  sends `ready` with `"katy":{"state":"disconnected"}` and serves every command; what the pilot sends then queues.

Then one request per line:

```json
{"id":1,"method":"tell","params":{"text":"start my day","pilot":"test-pilot","via":"brij","key":"brij-7f3a"}}
```

Each request gets one line back, `{"id":1,"ok":true,"result":{...}}` or `{"id":1,"ok":false,"error","code","status"}`.
Requests run concurrently. Lines with no `id` are events: `{"event":"ready","protocol":"katy-rpc","version","app",
"hero","katy","commands"}` first, then `{"event":"changed","katy"}` whenever the conversation or katy's presence may have
changed (fetch `thread` then), and `{"event":"effort","effort","branch","via"}` when the main checkout's effort may have
changed (refetch `efforts`, `pr` and `thread`). 1.3.0 added the `effort` event, each thread's `effort`, `newByEffort`,
`threadEffort` on what `wait` hands over, and an `effort` param on `tell`, `say`, `ask`, `find-work` and
`push-request`: the app's selected effort, `main` for none. 1.4.0 added `asker`, who asks for an approval. 1.5.0: `say`'s `reply-to` takes a request's id, and `wait`'s answer always carries a `hint`, the hook-mode rules. 1.5.1: a thread's first effort is always recorded, main included, so a thread started in main stays there: katy's own first reply there used to tag it with the current effort, when an app started it with `effort: main` while the checkout was in an effort, or when the checkout switched to an effort before that reply. 1.6.0 added `rules` and `signoff`, and `signoff` on `status`. 1.7.0 added chat-mode turns: `thread-assign`, each thread's `feat`, `katy.thread` (katy's current thread) and the "Chat (unsorted)" thread (id `00000000-0000-4000-8000-000000000c4a`). 1.8.0 added `token` on a named rpc's `ready` and the `not-katy` code ("One katy, one writer"). 1.8.1: `say`'s `reply-to` takes an answer's id too, marking the pilot's pick heard (it stayed delivered, and brij said "sent, not heard yet" under katy's reply). Asked to close a thread, `close` now needs katy's finding said in it first (`no-finding`). 1.9.0 added the pilot's presence (`presence`, the `presence` event, `presence` on `ready`, `status`, `thread`, `onboard` and `wait`, the `stopped` code) and `kind` (decide, look, fyi) on `say` and `ask`, shown as `attention` on items. 1.10.0 added `zerostars` on `onboard`, the Zerostars block in `coreRules` (katy's vendored list), and `rules.zerostars` in a sign-off. 1.11.0: `effort-switch` is the switchover: it answers at once with its `thread`, and `{"event":"effort-switch","thread","to","from","state":"preparing"|"ready"|"failed","branch"?,"error"?,"code"?}` follows it; the `effort` event comes only once it is ready. 1.12.0 added `title` on `ask` (a question starts a titled thread, as `say` does; `title` on its item), and agents working outside the hero: `agent` takes any git work tree and `pr`, and each `agents` worktree has `repo` (its origin URL outside the hero, else null), `pr` and `external`. 1.13.0 added the pilot's idle timer (`takeover` on `status`; `--active` and the `activity` signal; a named rpc runs its clock; `expired` on the warning question once the clock settles it) and `auto` on `presence` (an app's automatic return, away to here only, `by: auto`); presence set by the clock is `by: timeout`. 1.15.0 added `assess` and `due` on `onboard` and `status`. 1.16.0 added `build`, katy's build records, and `builds` on `status`. 1.17.0 added the agent hooks (below). 1.18.0 added the pilot's Help: `help-request` (a `request` inbound with `action: help`, `about`, the item's `text`, a question's `options`, `recommended`, `answer` and `open`, the thread's `title` and `history`), the pilot's quick actions `thread-request <thread> <kind>` (`status`, `help`, `proceed`, `snooze`, `close`, `drop`; each a `request` inbound with that `action` and the thread's history; a snooze that runs out comes as `action: wake`), and `asked` and `snoozed` on each thread; 1.18.1: Help and `status` on a closed thread leave it closed (katy answers in it); `proceed`, `snooze` and `drop` there are refused, `closed`; and settling a question from the pilot's typed word: `settle` (katy's), `unsettle` (the pilot's, a `request` inbound with `action: unsettle`), and `from` and `via` on an answer item and on `word`. 1.19.0: `due` lists the assessment only when KATY.md opts in, with `target`, `reports`, `performance` and `warnings`. 1.20.0 added `reply-to` on `ask` and `propose` (as on `say`: the pilot's message, answer or request it answers, its thread, the message answered) and `replyTo` on a question item; an app nests katy's item under a pilot message only when its `replyTo` names it. 1.21.0 added tested setups and the doctor: `--model` on `onboard` and `connect`, `setup` on both, `doctor` on `onboard`, the `setup` and `doctor` commands, the `untested-setup` code, and `setup` in a sign-off. 1.22.0 added the pilot's ✓ (goal brij-thread-ack): `thread-request` kinds `carry-on` and `hold` (a pilot message in the thread during the window holds it too), `say --plan` (katy's plan, `plan: { request, holdUntil }` on its message and item; the window is 2 minutes or the pilot's KATY.md `Hold window: <duration>` such as `90s` or `1m30s`, 30 s to 30 min), katy's clock's go (a `request` inbound with `action: go`, the `plan` and `holdUntil`, with katy's close of the thread), `carried` on each thread (`{ id, at, state: planning | holding | held | going, plan?, holdUntil? }` or null), and the `already` and `too-late` codes; a hold is handed over ahead of anything else in the same wait. Params are named as in the usages (`reply-to` or `replyTo`); `images` and `hints` may be 1.23.0: `status`'s `signoff` is the sign-off in force, the session's own or, carried across sessions and days while the rules stay as signed, the pilot's last one (`carried: true`, its `session` and `at` that sign-off's); it is null only once a rule changed and until the pilot signs the change. 1.26.0 (renumbered past the open 1.22 to 1.25 chain) added the end-of-day reminder: `breaktime` on `status` (`on`, `afterMs`, `everyMs`, `dayStart`, `activeMs`, `thread`, `done`); a named rpc's clock opens one "End of day" thread (an FYI question with Wrap up for me, Snooze 1 h, Not today, I'm done) past the pilot's Break after and reminds there every Remind every; presence set by Wrap up for me is `by: wrap-up`. 1.26.1: the sign-off review names, never shows, the pilot's unchanged rules a hero or core change touches (katy-rules-sign-changes, "One-line labels"): such a rule is carried (`change: "unchanged"`, `carried: true`, out of force until the changes-since-your-sign-off entry is signed, as before), listed by name under that change (`touches your rules: …`, in the changes-since-your-sign-off entry's `pilot` text, so the screen and Review one by one both show it) rather than as a full entry, so a hero or core change alone is one screen; and a conflict's `hero` cites fewer rules, the guarded subject `releases` split into pushes (ship, deploy, publish and release count as pushes too), merges, lands and releases. 1.26.2: a named rpc records its app's pid (`KATY_APP_PID`) in its slot as `appPid` and ends once that app is gone; a slot whose rpc or app is gone is taken over by the next rpc, not refused `rpc-running` (an rpc a launcher such as `npx` kept running after its app exited used to lock the app out); its token and writes stop counting once its app is gone; and a state save (`save-state`, `state save`) runs to its end through a SIGTERM, SIGINT or SIGHUP, as an effort switch does, its git in a process group of its own with a 6 s deadline (`KATY_SAVE_GIT_TIMEOUT_MS`). 1.26.4: the away wording says "carry on", never "shipping", since nothing reaches production while the pilot is away: the idle timer's warning title is "You look away: in <n> min I'll carry on with the work" and its deadline message starts "You're away; I'm carrying on with the work."; the `away` presence rules say "your cue to carry on with the work"; the End of day's Wrap up for me says "wind down and start nothing new". An app that matches the old strings needs the new ones. 1.26.5: `newByEffort` counts New open threads only; a closed thread with unread items was counted too, so an effort's badge could be larger than its Open tab's New count. 1.26.6: `close <session> <thread>` takes `--finding <text>` (katy's finding, said in the thread with the close, in one step) and `--since <id>` (the proposal the close follows: a thread with any activity after it, a message, question, answer, close, reopen or request, is refused `changed`, nothing written), so a Sweep's Apply closes only the threads still as they were when katy proposed closing them; the close answers `finding` (the message's id) and `since`. The playbook's Sweep: icon rows under a legend, set off by a rule, imperative buttons ("Apply as proposed", "Hold off"), skipped rows, and the Sweep thread closed after its summary on Apply. 1.26.7: on the trunk, an effort whose `branch` is the trunk is current only for its own pilot: another pilot's made `efforts` (and a switch to `main`) answer that effort as current, so the picker put the pilot in someone else's effort and a switch to main never reached main mode. `find-work-categories` with no `--effort`, `find-work`'s fallback and a new thread's effort tag read the trunk the same way, as the asking pilot. 1.26.8: `katy:wait` marks what it returns heard in the same locked step (`acked`, and `--no-ack` to only look), so an item is no longer left `delivered` for katy to ack, and the app's Retract window closes when the wait returns it: `withdraw` then answers `read`, and katy gets a `retract` only for an item a `--no-ack` wait left delivered; `connect` and `onboard` carry `unhandled` (`id`, `kind` message or request, `at`, `thread`, `text` or `action`): the pilot's messages and the requests that want katy's word (not snooze, wake, hold, go or unsettle) that a wait handed over on the current link or on the last earlier link a wait handed items over on (connects that hand nothing over do not push an item out), with no `katy:ack` of katy's and nothing katy said in their thread since (katy's clocks and scripted notes, such as an effort switch's, the idle timer's and the End of day's, do not count). 1.26.9: added `inbox` (katy's own session's view of the pilot's inbound: rounds of `wait` until something comes, flat items, `--fields`, `--format text`, and an ack of exactly what it showed); `wait` is unchanged. 1.26.10 added `pr --ready-check [--effort <name>]` and `pr --ready-check <ref>...`: read only, whether each PR is ready to ask the pilot to merge (`prs`, each with its checks, `ready` and the named `blockers`). 1.26.11 added the idle-slots form of `find-work`: `agents` (a list of roster names, or one string of them split by commas or spaces) in place of `agent`, each on the roster (`missing`) and idle (`busy`), listed once and not with `agent` (`invalid`); one thread titled "Find work for <n> idle agents (<effort>)" (`main` in main mode, `no effort` on a branch no effort claims), and its `find-work` request, `find-work-approve` and `find-work-decline` carry `agents`, the names comma-joined, instead of `agent`. The single-agent form is unchanged. 1.26.12: the pilot's Wrap up moves what still needs them into threads of their own: `close <session> <thread>` takes follow-ups (`--follow-up:<n> <json>`, `followUps` over rpc: each `{"text", "title"?, "options"?, "recommended"?, "hints"?, "from"?}`) and, with the close, opens one thread per item: a Decide (a question with `attention: decide`) when it has clear choices (2 or more `options`) or `from` names an open question in the closing thread (its buttons come along, however many, and there they are spent, `expired`; any follow-up's `from` question is spent), else a conversation (a titled katy message). An item an open thread a close opened already tracks (one for the same `from`, or, in the same effort, one with the same title, compared on the full text when the title was derived) is not opened again, nor twice in one close; threads started otherwise never count. The new threads, the finding and the close are one write; the finding is clipped so its list always fits within the text limit. Each new thread's first item carries `followUp` (`{ thread, from? }`, the closed thread and the item) and the closed thread's effort; the finding lists the threads opened ("Opened for your input:") and those already open ("Already open:"); the close answers `opened` (`{ thread, title, kind: decide | conversation, from? }`) and `tracked` (`{ thread, title, from? }`). Each line of a request's `history` carries its item's `id`, and `open: true` on a question still waiting for the pilot's pick, so katy can name it as a follow-up's `from`. 1.26.13: the roster moved to `katy: { subagents: [...] }` (and `subagents-limit`) in the pilot's local config; an `orchestrator: { subagents: [...] }` one is moved there on first read with the same names, the old key left unused; `concurrent-subagents` is no longer read (a missing roster gets 4 names); `agents` adds `migrated`, the names moved. 1.26.14: brains are parked by effort id (main mode's under `main`), so a renamed effort keeps its brain, and one parked by name moves to the id on the next switch or save (never on a read); `status` carries `brains` (`key`, `effortId`, `effort`, `current`, `orphaned`, `leftover`, `legacy`, `path`, `changedAt`, `bytes`; the live brain first, then the rest newest first; `brainsError` and an empty list when a brain can't be read), and `brain <brain>` (params `{ brain }`; `key` stays the call's idempotency key) answers `{ key, effort, text }`, read only, the text scrubbed as a state save scrubs it, or the `no-brain` code. 1.26.15 added `handoff <text> --from <label>` (side `session`, a new value in `commands`: any session in the hero but katy's, not guarded): another session's notes, a `handoff` inbound (`label`, `text`, `source: session`, `note`), `from: session` in `inbox`, and `handoffs` (the unheard ones, as the inbound) on `status` and `onboard`, for a chat-mode katy, which acks each with `ack`; to any caller but katy's own session (an app's rpc included) those two show only `handoffsWaiting` (their count) with a `handoffsHint`, and `ack` of a handoff is refused (`not-katy`). It is never in `thread`'s `items` or the `queue`. It is never the pilot's: no answer, approval, presence or idle-clock activity, no reply target for `say --reply-to`; its text's secrets redacted, at most 8192 characters (`too-long`, 413), label one line of at most 80 with no control, bidi or zero-width characters and nothing that would be redacted (`invalid`); one unheard handoff per session and label (the same session's newer one replaces it), at most 5 unheard (`too-many`, 429). `inbox --format text` escapes the zero-width characters U+200B, U+2060 and U+FEFF too (the joiners U+200C and U+200D stay as written). 1.26.16: threads carry a feat. `thread`'s threads each carry `feat`, `{ id, name }` (`name` read from the doc now, so a renamed doc shows its new name; the name it had when set when the doc can't be read; null when neither is known) or null, where it was an id string set only by `thread-assign --new --feat` and `retag --feat`; `say` and `ask` take `feat`, and katy-side `thread-feat` sets or clears it (`none`); an id that isn't a kb doc's (in the hero's `kb/` or on an effort's branch) is refused, `no-feat`; a thread a feat starts takes the feat's effort, main for a trunk feat. 1.26.17 added `at` on `efforts` and `status` (and `effort` on `status`): while an effort is current, its root's quid, the `--at` new docs are minted with (`nosedive --at <at> crud <kind> <gist>...`, landing in `efforts/<name>/`), null in main mode; and, while one is current, `onboard`'s `playbook` ends with that line and `hook agent-brief`'s note names it. `--at` stays explicit: with none, crud mints in the hero's primary root. 1.26.22: the mode with no effort is called `hero` ("Focus on the hero": no effort and no PR in context, the main checkout on the trunk), no longer `main`, the trunk branch's name. Answers carry `hero`: `mode` on `efforts`, `find-work-categories` and `pr`, an `effort-switch`'s `to` and `from` and its "Switching to hero" thread, a find-work-idle `scope` and its thread title, the `newByEffort` key for untagged threads, a brain's `key` and `effort` (`hero`), and the codes `hero-mode` (were `main-mode`). `main` stays an accepted alias wherever a mode is given or read: `effort main`, `effort-switch main`, `retag`, an `effort` param, `find-work-categories --effort main`, `brain main`, and the markers, brains and state paths an older katy wrote: a brain marker saying `main` and a parked `katy/efforts/main/BRAIN.md` (on this machine, and on the state ref at the next save) move to `hero` on the next switch or save, under their lock (a read, `status` or `brain`, moves nothing: it lists the `main` folder under `hero` meanwhile); when the hero already has a brain with other text, the `main` copy stays, listed as a `leftover`. `hero` is a reserved effort name, like `state` and `main`: `effort --new hero` is refused (`invalid`), and while an effort an older katy let take the name exists, `effort hero` is refused (`reserved`, naming `main` as the way meanwhile) and `efforts`' markdown says so. An app tells a katy that knows `hero` by this version: send `hero` to 1.26.22 or later, `main` to an older one. An app built before 1.26.22 shows the no-effort mode as unknown against this katy (its New count is keyed `hero`, and a brij /home Focus row reads `mode: hero`) until it is updated; it can still switch there with `main`. An effort that already took the name `hero` is folded into the hero mode wherever katy reads the name (a thread tagged `hero` is untagged, a marker or brain key `hero` is the hero mode's, `effort hero` refused): retire it. 1.26.23 added `match` on `efforts` (`matches`: the live effort roots whose name or gist share words with it, best first, each `weak` or not; `retired`: the roots left out, with why) and `gist` on each effort row. 1.26.29 added `katy:hook install --automode [--dry-run]` (the hero's autoMode into the user's Claude Code settings) and the doctor's `automode` item, whose status may be `outdated`. 1.26.34 (renumbered past the open 1.26.30 to 1.26.33) added approvals (above, "Approvals"), a prompt router to brij, not a security boundary: `approval-request` (answers `approval` and `expect`: `digest`, `expiresAt`, `keyId`), `approval-wait` (takes them back) and `approval-decide` (side app; only brij's own named rpc holding its slot, else `not-app`; `changed` for a card that no longer shows its call), each answering `approval`, a card (`id`, `at`, `expiresAt`, `event`, `tool`, `command`, `summary`, `label`, `hint`, `grade` low, mid, high or null, `askRule`, `asker`, `askerShort`, `askerKind`, `agent`, `cwd`, `session`, `agentId`, `agentType`, `feat`, `dive`, `via` hook or command, `appKey`, `digest`, `decision` (the signed one), `state` pending, allow, deny or expired, `decidedAt`, `by`); on brij's named rpc, `hello` takes `approvals: true` or `false` (a page is open to show cards: recorded in its slot with the rpc's public decision key, and answered `approvals`; `false` ends the cards waiting on that key) and `{"event":"approvals","approvals":[...]}`, the pending cards, whenever they change or brij qualifies, once with `note` and `stale` after a restart ended the cards an older key's rpc left; the `expired`, `already` and `changed` codes on a decide; and `hook permission`. 1.26.35: `pr --ensure` puts the effort root's gist, its `## Goals` (else `## What we want`) and its scopes' `prs:` (by repo, each a full link with its state, merged, open, draft or closed, where gh or az can tell, else the link alone) above the changes, giving way over the cap before any change is trimmed (states, then PRs, then goals' lines, then goals, down to the gist; the changes are cut only after that); the cap on GitHub is now 65486 characters (3950 on Azure DevOps still); and a `--dry-run` answers the `body` it would write. 1.26.36: `model` on `status`, the session's working model (`harness`, `claimed`, `observed`, `observedAt`, `working`, `source`, `drift`, `warning`), from the model katy's Claude Code hooks observe in the session's transcript; a drift from the claimed model posts one "Model changed" message (attention `look`) and the untested-setup gate judges the observed model. 1.26.37 (numbered past the open 1.26.36) added Stop's wind-down (below, "Stop winds down"): `windDown` on the pilot's presence (`state` winding-down or safe, `thread`, `since`, `stop`, `reported`, `safeAt`) wherever the presence goes (`presence`, `status`, `onboard`, `thread`, `wait`, `ready`), and a `presence` event whenever it moves, not only when the presence does; `windDownStep` on a `presence` answer that opened or closed the thread; `reported` and `safe` on `hook agent-stop`. An app built before it sees the presence as before. 1.26.38 (renumbered past the open 1.26.36 and 1.26.37) added `full` on `agents` (every roster name busy); `hook agent-brief` names katy's own subagent that no hold names (from Claude Code's meta file: its Agent call, and `spawnDepth: 1`) and gives its name the worktree a brief's `Your worktree: <path>` line names; `hook agent-start` takes the roster name a description opens with; and a name whose subagent the meta file marks `finished` since its hold began is free, and off its worktree, though no SubagentStop came. 1.26.40 (renumbered past the open 1.26.39): katy never blocks on a harness prompt. The playbook's **Never block on a prompt**: in both modes, katy's own session runs only any katy command, and nosedive's own bookkeeping actions the hero's allow rules cover (`pass --turn`, `pack`), but `state compact`, `land` and `bail` (prompt-free while the hero allows `npx -y nosedive@dev *` with and without a `KATY_SESSION=` prefix), reads, `git fetch`, `status`, `log` and `diff`, and status actions, and hands anything that might prompt (a land, a bail, a merge, a force push such as the one `push` prints, one waiting on an app's approval card, a delete, killing a process, a guarded abort, starting a difit, `state compact`) to a short-lived subagent briefed with the exact command and the pilot's quoted word, so only that subagent waits on the prompt; in hook mode its questions go through the app (`ask`), never the harness's question dialog. `hook agent-brief` gives every subagent of katy's session the command rules (one plain command per tool call, with no `;`, `&&`, `||`, pipes, `cd`, `VAR=…;` prefixes or shell functions, literal paths, no shell variables or stray `NAME=` assignments (a literal env prefix the brief gives is fine), no wrapper between an env prefix and the command, no `git stash` in a shared repository, a push only with an explicit refspec, never a bare `git push`, a guarded command (push, land, merge, delete, kill, …) only as the brief gives it, with the pilot's word quoted, never retried once denied); a subagent that takes no roster name (a subagent's own subagent, one unnamed under a soft roster limit, or a resumed one whose name another holds), which got nothing before, is now told "You are a subagent in a katy session's tree, with no roster name." and the command rules alone. No rpc command or answer changed. 1.26.48 (renumbered past the open 1.26.39 to 1.26.47) added katy's recommendation on an approval card: a card made for brij's key is queued for katy's wait as an `approval-request` inbound (`approval`, `expiresAt`, `tool`, `summary`, `command`, `cwd`, `asker`, `askerShort`, `askerKind`, `agent`, `askRule`, `feat`, `dive`, `via`, `note`; dropped once past its expiry), and `approval-recommend <session> <approval> <recommendation> <reason> [--rule <rule>]` (side katy, katy's own session only, else `not-katy`; `already` on a decided card, `expired` on an ended one, `already-recommended` once a card carries one: the first stands) sets `recommendation` (approve, deny or ask), `reason`, `rule`, `recommendedAt`, `recommendedBy` (`katy` or `unverified`) and `recommender` (`via`, `session`, `agentId`) on the card, each null until then (`already-recommended` answers the card's own in `details`), and `hook katy-only`, a text guard rather than a boundary, denies a subagent's plain `approval-recommend`, `katy:wait` and `katy:inbox` and marks the cards katy's own `approval-recommend` names; brij's rpc sends the `approvals` event again when a card's recommendation changes. Advisory only: it never allows or denies a card. An app that predates it shows the card as before. 1.26.49 (renumbered past the open 1.26.39 to 1.26.48): katy never pushes the trunk, which a hero may protect (direct pushes refused, rebase and fast-forward merges only). `effort --retire <name>` runs twice: the first builds the retire commit, now `root(<name>): …`, and answers the push of it to its own branch (`via`, `nosedive/katy/retire/<name>`, `pushed: false`, `then`); run again once that branch is up (`pushed: true`), it opens or finds its draft PR into the trunk (`retirePr`: `{action: created | found | failed, id, url}` or `hint`) and answers the deletes; once that PR merged by any merge (a `root(<name>): retire` commit on the trunk deleted this effort's own root, by id), a run answers `landed: true` and opens nothing; its deletes are branch deletes, run on the pilot's word. `--retire --into` keeps its shape, its commit `root(<name>): …`, and is refused `trunk` for a target on the trunk. `assess --write` commits `root(hero): quality report …` (was `katy(assess): …`); for the trunk (the default target) it pushes `nosedive/katy/assess/<day>` (`written.branch`, `written.into` the trunk) and opens its draft PR into the trunk (`reportPr`, as `retirePr`); a report waiting on such a branch counts as this period's (one whose newest PR was abandoned doesn't, and the day then writes `<day>-2`), the trunk is read first, and a run that finds it on its branch opens its PR if none is open. `due` stays network-free: it reads the report branches as `--write` last fetched them with `--prune`, less those `--write` last found abandoned (kept per machine, re-asked live on each `--write`, dropped once the branch is gone) and those a cadence old that never merged. A retire branch off the trunk counts only when its tip is this effort's retire commit. `katy:push` keeps `root(<scope>)` commits in groups of their own, compacted as `root(<scope>): …`, never folded into a feat. `pr --ensure` sets no merge strategy on Azure DevOps (was squash): the trunk's branch policy decides it. 1.26.50 (numbered past the open 1.26.39 to 1.26.49): `pr --ensure` on an effort's PR writes the effort root's body as its description, its relative links made absolute on the effort branch, then a count line per scope; its PRs are no longer listed, nor its gist, goals and feats, and nothing is trimmed: a description over the host's cap is refused, `code: "too-long"` with `details` `length`, `cap`, `cut` and `pr` (whose `action` is `too-long`, also on a dry run), and the PR is left as it is. The answer's `pr` carries `length`, `cap` and `cut` for an effort's description. `doctor` answers `warnings` (when there are some; `effort-pr` for an effort root over the cap), which never fail it. 1.26.52 (numbered past the open 1.26.51): an effort's `meta.hero-pr` is its PR's URL and `meta.branch` is `meta.hero-branch` (both deprecated forms still read). `efforts` rows carry `heroPrUrl` (null for a bare number) and `deprecated` (the meta keys in a deprecated form); `find-work` answers `heroPrUrl`, and its `defaults.heroPr` is that URL when the root records one; `pr --ensure` and `pr --attach` write the URL; `doctor` warns `effort-meta:<name>` for a root in a deprecated form. 1.26.55 (numbered past the versions other open PRs claim): a switch to an effort reads it into BRAIN.md (issue #113), in katy's own block between `<!-- katy:tree-begin: … -->` and `<!-- katy:tree-end -->` lines, rewritten on each switch, all text outside it kept: the effort's overview (its root doc, stage, open feats and dives with their owners, the questions waiting on the pilot, `nosedive next`'s lines), and on a kept brain a dated "Since you were last here" under it (feats and dives added, landed, bailed or dropped since it was parked; a dive linked by `dives.feat` reads its state from its own meta), against a snapshot capped at 40 feats and 40 dives; the ready message's `did` says which. The hero mode is unchanged. 1.26.56 (numbered past the versions other open PRs claim): `efforts` rows carry `established` (boolean): true when the trunk lists the effort's root (by its id, or by its path for a root with no id), false while the root rides only its effort branch (minted, not merged yet) and again once a retire took it off the trunk. It reads origin's trunk as last fetched (the local trunk when origin has none), no network; `markdown` says "branch only" for a minted one and "not on the trunk (retired)" for a retired one. The trunk is origin/HEAD's branch; with origin/HEAD unset, `main`, or `master` when only `master` exists (on origin or locally). An older katy sends no `established`: an app shows nothing for it then. `retired` on `--match` is unchanged. 1.26.57 (numbered past the versions other open PRs claim) names the presences for what katy's team does, Ship (`here`), Tidy (`away`) and Rest (`stop`), stored values unchanged: every presence katy answers (`presence`, `status`, `onboard`, `wait`) carries `label` (its `name` and one-line `meaning`) and `labels` (all three), as do the `ready` event's `presence` and the `presence` event (`labels`), so apps show them rather than hard-code them; `katy:presence` also takes `ship`, `tidy` and `rest` (and `work` and `play`); in Tidy, `find-work-categories` answers only the low-risk categories with `tidyOnly` and `auto: true`, `find-work` refuses another with code `tidy-only` and answers `auto: true` (its request carries `auto`), and katy starts that work itself, no proposal. 1.26.62 (numbered past the versions other open PRs claim) added the approved models (goal katy-approved-model): `approved`, `approvedModels` and `approvedFile` on `setup` (onboard, connect, `katy:setup`), and the `unapproved-model` code: a command whose work reaches a KnowBoss repo while the session's working model isn't approved is refused, whatever the pilot said yes to; `katy:hook agent-start` answers `why: unapproved-model`, for the session's model or a `model` its Agent call names. 1.26.64 (numbered past the versions other open PRs claim) added `value` (`present`, `filled`) to each `pr --ready-check` verdict, and the blockers `no Value` and `Value is empty`: a PR needs a `## Value` section that says in words what gets better and for whom, whatever else is true of it, a Proof of n/a included. 1.26.66 (numbered past the versions other open PRs claim) added `pilots` on `onboard`: each `kind: pilot` doc in the hero's `kb/`, by name (`name`, `title`, `pronouns`, `given`), with the pronouns the doc gives (`meta.pronouns`, else a `Pronouns:` line in its body, else a slash pair such as she/her in its gist, else in its body) or `not given, use they/them` (`given: false`); never inferred from a name. The playbook has katy read a pilot's doc before it refers to them by pronoun, use they/them when it gives none, and be they/them itself, as its agents are. 1.26.67 (numbered past the versions other open PRs claim): a pilot may switch to another pilot's effort as its helper: `effort <name>` and `effort-switch` no longer refuse it, so **`refused` no longer comes back for another pilot's effort**: an app that greyed out its Switch on it now switches. The switch never writes the effort's root, so only a handover (`--assign`) changes its pilot; the outcome and each `effort-switch` event carry `helper` (true for another pilot's effort), and its ready message says the effort stays theirs. The marker (`.nosedive/local/katy/effort.json`) now records the effort's `id`, the switching `pilot` and `helper`; one worked on the trunk is current for that helper alone (in `efforts`, `status`, find work and a new thread's effort, winning over their own trunk effort) while their helper marker names it on the trunk and the effort still exists, by id, and is still another pilot's; an own switch's marker, an older katy's, another pilot's on a shared checkout, or one naming a retired effort never overrides a pilot's own trunk effort. An effort worked on the trunk lands on current trunk, on a local branch named for it (`<name>`, or `<name>-<n>`), never on another branch that merely tracks the trunk: one behind origin's trunk is fast-forwarded; when each has diverged, a fresh `<name>-<n>` is made from origin's trunk, tracking it, the diverged ones left untouched (the switch's `left`, and its ready message, say so); `efforts`' `local` follows the same rule. A helper's `katy:push`, `pr --ensure` and `pr --attach` are refused `helper` (403), naming the effort's pilot; their dry runs still plan. In Rest a plain switch (`effort <name>`, `effort-switch`) is allowed only once the wind-down has posted Safe to switch, since it pushes nothing but the pilot's own state; until then (still winding down, or no wind-down recorded) it is refused `stopped`, its message saying to wait for Safe to switch; `--new`, `--retire` and any other `effort` form stay refused. Safe to switch says so. An app built for 1.26.66 ignores `helper`. 1.26.72 (numbered past the versions other open PRs claim): a feat id (`say`, `ask`, `thread-feat`) is found in an effort root's own folder too (`efforts/<name>/`, where docs minted with `--at` land), in the main checkout and on each effort's branch; it was refused `no-feat` there. 1.26.73 (numbered past the versions other open PRs claim): katy's skills install per user: the `skill` item's `fix` (in `doctor` and on `onboard`) is `npx skills add -g KnowBoss/nosedive-katy`, and a project-scope copy in the hero (installed without `-g`, it leaves untracked files there) is `missing`, its `fix` removing it there (`npx skills remove -y become-katy braindump`) before the `-g` install. 1.26.74 (numbered past the versions other open PRs claim) added parked threads: `park` and `unpark` (the pilot's, `<thread> --pilot`, or katy's, `<session> <thread>`; idempotent, `changed`), and `parked: true`, `parkedAt` and `parkedBy` on a thread while it is parked, an idea or spec kept for later. Unlike a snooze it has no wake time; the pilot's message or quick action in the thread, a question of katy's there, or a close or delete unparks it, while katy's plain word there doesn't. A Sweep leaves parked threads out of its rows (one `Parked (N): <title>, …` line instead), and katy reviews them row by row only in a sweep of parked threads. 1.26.75 (numbered past the versions other open PRs claim) compacts the brain at wind-down: when BRAIN.md is past 200 lines at Rest's Safe to switch or at End of day's Wrap up for me (not counting katy's tree block and braindump section), katy archives it unchanged as a backstop to `.nosedive/local/katy/archive/<effort-or-hero>-BRAIN-<day>.md` (`-2`, `-3` for a same-day one; never overwritten, read back byte for byte before anything else; local to that machine, never on the state ref) and that message names the archive and asks katy's session to add what only its chat knows, run the new `katy:brain --archive` (`{archive, lines, host}`), and at once rewrite BRAIN.md short (Setup, Open PRs, Waiting Decides, Merged today, Lessons; katy's tree block kept; a line pointing to that archive, local to its host). An archive that fails says so instead ("Brain not archived: <reason>; not compacted"). It added `archive` on `presence.windDown` (null when the brain was short), on the Safe to switch and Wrapping up messages' `winddown` and `breaktime` marks, and on the `presence` command's `windDownStep`. A stray file in `.nosedive/local/katy/efforts/` no longer breaks `katy:state save` or the brain list: only folders there are parked brains. 1.26.76 (numbered past the versions other open PRs claim): `efforts --match` tolerates small typos: a word of 5 letters or more that matches no effort word exactly matches one a typo away (1 edit; 2 from 7 letters; a swap of two letters is 1), listed in the match's `fuzzy` (`["martixc→matrix"]`); a match on typos alone is `weak`. 1.26.79 (numbered past the versions other open PRs claim): katy's log rotates. `log` (rpc params `{}`) reads the live log's size and the archive's; `log --rotate` (`{ rotate: true, days? }`) moves whole closed threads with no event for more than `days` (3) and nothing waiting in them (no unanswered Decide, no item katy hasn't heard or handled, no pending request, close check, snooze or ✓) into `.nosedive/local/katy/archive/log-<day>.jsonl`, with the reads and acks all of whose items moved; open, parked and deleted threads, Chat (unsorted) and events in no thread (presence, approval cards, handoffs) stay; `log --thread` (`{ thread }`) reads one thread by id, live or archived (`archived`: its segment, or null). Rest and Wrap up for me rotate from the wind-down step, at most once in 12 hours, and Rest's Safe to switch (or, for Wrap up for me, a katy message in the End of day thread) says how many threads moved and how to find one. `log --rotate` is a guarded write (`not-katy` for anyone but katy's session or a running app while katy is claimed); `log` and `log --thread` are open. `thread`, `items` and the inbox list the live log, so an archived thread drops off them as a deleted one does; any write naming one by id (`reopen`, `close`, `delete`, `seen`, `close-request`, `thread-request`, `help-request`, `say`/`ask`/`propose --thread`, `tell --thread`, `retag`, `thread-feat`, `thread-assign`) brings it back live first, with its items' delivery as it was. `state save` puts the live log and the archive on the ref, so a thread rotated before any save still restores on a fresh machine; `state restore` leaves them out of the live log unless the ref has newer events in one. An app built for 1.26.76 sees archived threads leave its list. 1.26.81 (numbered past the versions other open PRs claim): an effort root names its owner `meta.lead`, the one accountable for it; `meta.pilot` is its deprecated name, still read when a root has no `lead` (`lead` wins when both are set), warned of once per root on stderr and by `katy:doctor`, and dropped in a later release once heroes have moved their roots. `effort --new` and a handover (`effort --assign`) write `lead`, a handover renaming a `pilot` where it stands. Each `efforts` row, each `efforts --match` match and `effort --new`'s `created` carry `lead`; `pilot` stays beside it, the same value, so an app built for 1.26.79 reads on unchanged; read `lead`, falling back to `pilot` for an older katy. A helper's refusal (`helper`) names the effort's lead. 1.26.82: `effort --new` takes `lead`, the effort's lead; `pilot` stays its older alias, and the two naming different leads is refused `invalid`. Find work (`find-work-categories`) now reads an effort root as `efforts` does: a root with no `lead` (or `pilot`), or of a kind other than `katy:effort`, `effort` or `bridge:effort`, is no effort there either, and an effort's own categories come only from its `meta.find-work` list. 1.27.0 added PR watches (below, "PR watches"): `watch-pr` (side both; `{ url, katyThread, thread?, asked?, days? }` adds one and answers `watch` and `existing`; `{ list: true }` answers `watches`, `interval` and `maxInterval`; `{ drop: <watch> }` answers `dropped`), each watch `{ id, pr, host, number, thread, threadUrl, katyThread, katyThreadTitle, asked, createdAt, expiresAt, lastCheckedAt, nextCheckAt, replies, lastError? }`; the codes `unreachable`, `closed`, `no-thread`, `no-comment-thread`, `untrusted-host`, `broken` and `too-many`; the `pr-reply` inbound (`thread`, `watch`, `pr`, `commentThread`, `author`, `excerpt`, `url`, `asked`, `fromAsked`, `note`; `from: pr` in `inbox`), a `pr-reply` item in its thread; and the `pr-watch` inbound (`thread`, `watch`, `pr`, `commentThread`, `event` ended or failing, `reason`, `hint`; `from: katy` in `inbox`), a `pr-watch` item in its thread. Adding and dropping is a guarded write; `--list` is open. A named app's rpc polls the watches. An app built for 1.26.83 ignores the new item kind. 1.27.1 added `close-iteration-request` (`--next iteration|done`): the pilot's Close iteration, a `close-iteration` request in a thread of its own, with `next`, `effort` and `branch`; katy runs `push --close-iteration` (with `--done` for done), then cuts the next iteration or, done, retires the effort. `push --close-iteration --done` keeps `done` in push.json with the close, so once the PR merged no run cuts a next iteration (`step: done`, `done: true`); `--done` without `--close-iteration` is `invalid`. `effort --retire`, once its retire commit is on origin, drops a close of the effort's iteration still waiting in push.json (`closeDropped`, the iteration's branch). 1.27.4 (numbered past the versions other open PRs claim): `say`, `ask` and `propose` with `thread` alone refuse an id that names no thread (`missing`, nothing written), as `reply-to` already refused an unknown message; the Chat (unsorted) thread's id is always taken. 1.27.5 added the waiting state ("Subagents: the roster", Waiting): each `agents` roster entry carries `waiting` (`{ what, since }` while a busy agent waits on background work of its own, else null) and `staleWait` (`{ agent, what, since, at }` for a day after a wait timed out and turned its agent idle, else null); `agent <name> --waiting <what>` sets it; find work refuses a waiting agent `busy`. A waiting agent stays `busy: true`, so an app built for 1.27.4 sees it busy and ignores the new fields. 1.27.6 (numbered past the versions other open PRs claim) retitles threads: `thread-title` (the pilot's, `<thread> <title> --pilot`, any thread; or katy's, `<session> <thread> <title>`), idempotent (`changed`), records a `title` event in the thread's history (an archived thread comes back live first), and `thread` lists the new `title` with no `titleDerived`. 1.27.8 (numbered past the versions other open PRs claim) added `worktrees --audit`, a read-only audit of the worktrees and clones agents leave behind ([Leftover worktrees](#leftover-worktrees-katyworktrees---audit)), and `worktrees <dirs>... --audit` over named folders of clones too: `totals`, `caveat`, `rows` (each with its `landed`, `merged`, `superseded`, `pushed` or `unpushed`, and `landedBy`, its `inTrunk`, its PR's `head` and `via`, its `verdict` SAFE, KEEP or CHECK, `reason` and, for SAFE, `remove`), `removal` (those commands in order) and `markdown`, the table a shell prints (left out with `--json`). 1.28.0 (numbered past the versions other open PRs claim) watches the pilot's own PRs for reviews (below, "PR watches", Mine): `watch-pr --mine on|off` (`{ mine }`), a new inbound kind `pr-review` (one per PR per round: `pr`, `ref`, `title`, `head`, `reviewers`, `points`, `changesRequested`, `options`, `recommended`, `note`; `inbox` shows it `from: pr`), each watch's `mode` (`reply`, or `mine`, with a null `expiresAt` and maybe a null `katyThread`), and `mine` and `mineSkipped` on `watch-pr --list`; `watch-pr`'s `katyThread` is optional, a watch without one finding the PR's own thread or starting `PR watch: <ref>: <title>` with its first reply; and a whole Azure DevOps PR's watch leaves out az's own account, as a whole GitHub PR's leaves out gh's. An app built for 1.27.x ignores the new item kind and the new fields. 1.28.2 (numbered past the versions other open PRs claim) tells a title the pilot set from katy's: `thread` lists `titledBy` (`pilot` or `katy`, who last retitled the thread; absent for the title it started with), and katy's `thread-title` on a thread the pilot titled is refused, `pilot-titled` (409); the pilot's own rename still goes through, and their save of katy's own text makes the title theirs. A titled `thread-assign` into a thread the pilot titled files its messages and keeps the pilot's title (its answer's `title`). 1.28.3 (numbered past the versions other open PRs claim) makes a PR watch one per PR and comment thread, with a home thread and followers (below, "PR watches", Home and followers): `watch-pr <url> --katy-thread` on a PR already watched joins that watch (`joined: "home"` or `"follower"`) rather than adding one, and `--mine` takes over a whole PR's reply watch rather than adding a second; every item goes to the home only; a new inbound kind `pr-pointer` (`pointers`, each `{ watch, pr, ref, summary, home }`, `count`, `digest`, `note`; `inbox` shows it `from: katy`) tells each follower once a round what moved, a digest when several did; `watch-pr --drop <watch> --katy-thread <id>` drops one thread (a home passes to the oldest follower, as it does when the home is deleted); `watch-pr --follow-effort <effort> --katy-thread <id>` and `--unfollow-effort` have a thread follow every PR an effort's root lists; `--list` adds each watch's `followers` and the `efforts` followed, `--mine off` answers `kept`; a mine watch posts in its home unless a Decide is open there. An app built for 1.28.2 ignores the new item kind and the new fields. 1.28.6 (numbered past the versions other open PRs claim): `say`, `ask` and `propose` into a thread the pilot deleted, by `thread` or by `reply-to` the id that started it, are refused `deleted` (409) and nothing is written; the hint names a new thread or a live one (for `propose`, a live find-work thread). A closed thread, archived or not, still takes the write. 1.28.7 (numbered past the versions other open PRs claim) added `brain --list` (`{ list: true }`): the pilot's brains alone, `brains` (and `brainsError`) as `status` lists them, without the rest of the status, for an app's brains view; `status`'s answer is unchanged, and it reads faster. 1.28.11 (numbered past the versions other open PRs claim): a same-session `connect` that leaves out `model` no longer keeps the one said before: it answers `model: null` and `modelUnknown: {at, was}`, its `setup` is `unknown` and `pending` (with `hint` and `ask`), and the `untested-setup` gate (and `unapproved-model` for KnowBoss work) refuses until a connect says a model, the hooks observe one or `setup --confirm` records the pilot's yes; one whose `model` differs from the one before posts a "Model changed" message; `status`'s `model` adds `source: "unknown"` and `unknown`. 1.28.13 (numbered past the versions other open PRs claim): the pilot's timezone. `presence` (a switch, `--auto` and `--active`) takes `timeZone` (`--time-zone`), the pilot's IANA zone (`Intl.DateTimeFormat().resolvedOptions().timeZone`), kept on the `presence` or `activity` signal it logs (a `presence` inbound carries it too), or, when a request switches nothing and logs no activity, on a `timezone` signal of its own, which is no pilot action and nothing katy hears; it stays in the live log (never rotated out) and is saved to the state ref with the conversation; a typing ping that brings a zone other than the latest is logged even within its 5 s; a zone `Intl.DateTimeFormat` refuses is ignored, never refused. The latest one sent counts, but the pilot's own setting comes first: `meta.timezone` on their pilot doc (the pilot katy's state resolves); with neither, the machine's zone, as before. A pilot doc zone that isn't valid is ignored. `status` carries `timeZone`: `zone` (the one in use), `source` (`pilot-doc`, `app` or `machine`) and `ignored` (`value`, `why`) when the pilot doc's was ignored. The End of day's times ("since 09:28", "after 15:10") and the idle timer's ("Nothing from you since", "At", "before", "You're back") are on the pilot's clock, and the idle timer's Not today lasts to the pilot's midnight. Every End of day and idle-timer button carries a `hint` (the option's, as `ask --hints` sets): what it does, so Not today and I'm done no longer read alike. 1.28.14 (numbered past the versions other open PRs claim; it follows 1.28.13) finds pilots by katy's own pilot kind (its kind doc declares `git-name`, `git-email`, `pronouns`, `timezone`, `cde` and `katy.commands`): the state's pilot by git email, a pilot's doc for its zone, and onboard's `pilots`. A pilot doc is katy's as nosedive core writes a canonical kind, `kind: pilot` with katy's canonical scope (`nosedive crud <id> --kind katy:pilot` writes it); the literal `kind: katy:pilot` reads too. A `kind: pilot` with no canonical katy scope (a hero's own kind) still reads, deprecated, and a katy scope pinning a stale schema digest still reads: katy warns of either once per doc on stderr, and `katy:doctor` (`pilot-kind:<name>`, fix `nosedive crud <id> --kind katy:pilot`); a later katy drops the hero-kind fallback. No field an app reads changes. 1.28.15 (numbered past the versions other open PRs claim) added the `close-continue` item `wait` hands back once a close's effort PR merged or closed (not logged, so an app never sees it in a thread) and the `pr-watch` item's `event: watching`, said in the thread the close watches its PR from. 1.28.17 (numbered past the versions other open PRs claim): once an iteration's close sees its PR merged and cuts the next iteration, it moves the PR out of the effort root's `meta.hero-pr` into `meta.past-prs` (newest first, the last five kept, each with the iteration it closed), so `efforts` rows and `pr` answer `heroPr: null` until `katy:pr --ensure` opens the next PR, and add `lastPr` (`number`, `url`, `state: merged`, `iteration`, else null), the last merged one, for an app to link; `pr` also answers `heroPrUrl` and `iteration` (the checkout's, else null). 1.28.18 (numbered past the versions other open PRs claim): a closed home never keeps a PR watch: `close` moves each watch homed on the thread to its oldest open follower, else to the standing `PR watches` thread katy keeps open for this, and answers `moved` (`{watch, pr, ref, from, to, via: follower | standing}`); `watch-pr --list` adds each homed watch's `onClose` and the open `standing` thread. 1.28.20: an effort's iteration lists the PRs it brings in other repos as `work-prs` on its `meta.iterations` entry (scopes' `prs:` are no longer read); once a close cuts the next iteration, its `next` step answers `brings`, the closed iteration's `work-prs` (`{url, state?}`, the state where gh or az told).
lists.

1.29.0 adds draft threads: `tell` takes `draft`, `thread` exposes `draft`, `draftAt` and, after release, `sentAt`, and `send-draft` releases the original message without changing its timestamp. `wait` and `inbox` never deliver a draft before release.

1.31.0 adds the secret check on the pilot's words: `secrets` and `confirm` on `tell`, `secrets` on the pilot's `thread-title`, the `secret` code with its `details`, and `redacted` on their answers.

`key`, on any app-side write (`tell`, `answer`, the thread actions, the requests, `approval`), makes it idempotent: a
resend with the same key stores nothing and answers with the first item, `"duplicate":true`. Give each item a key of its
own (1 to 128 of `A-Za-z0-9._:-`) and resend until answered: with no katy session, what an app sends queues in katy's
log, written under a lock, so nothing is lost and nothing doubles before the next katy reads it.

```js
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const katy = spawn("nosedive", ["katy:rpc", "--app", "brij", "--protocol", "1"], { cwd: heroDir, shell: process.platform === "win32" });
const waiting = new Map();
let next = 0;
createInterface({ input: katy.stdout }).on("line", (line) => {
	const message = JSON.parse(line);
	if (message.event === "refused") throw new Error(message.error);
	if (message.event === "changed") refresh();
	else if (waiting.has(message.id)) waiting.get(message.id)(message), waiting.delete(message.id);
});
const call = (method, params = {}) => new Promise((resolve) => {
	const id = ++next;
	waiting.set(id, resolve);
	katy.stdin.write(JSON.stringify({ id, method, params }) + "\n");
});
```

## PR watches

Katy often asks someone something on a PR (a reviewer, the PR's owner) and needs to hear the answer. A PR watch
(katy-rpc 1.27.0, [`lib/katy/pr-watch.ts`](lib/katy/pr-watch.ts)) follows one comment thread, or a whole PR, on GitHub or
Azure DevOps and turns each new reply into an inbound item in the katy thread it names, as a pilot message would come:

```sh
nosedive katy:watch-pr https://github.com/acme/widgets/pull/42#discussion_r1234567 --katy-thread <thread> --asked octocat
nosedive katy:watch-pr https://dev.azure.com/acme/web/_git/widgets/pullrequest/7 --thread 31 --katy-thread <thread>
nosedive katy:watch-pr https://github.com/acme/widgets/pull/42
nosedive katy:watch-pr --list
nosedive katy:watch-pr --drop <watch>
nosedive katy:watch-pr --mine on
nosedive katy:watch-pr --drop <watch> --katy-thread <thread>
nosedive katy:watch-pr --follow-effort <effort> --katy-thread <thread>
nosedive katy:watch-pr --unfollow-effort <effort> --katy-thread <thread>
```

- **What it follows.** On GitHub, a review comment's thread (`#discussion_r<id>`, or `--thread discussion_r<id>`, `r<id>`
  or the bare id): its root comment and every reply to it; or the conversation from one comment on
  (`#issuecomment-<id>`: GitHub's conversation has no threads); with neither, every comment on the PR and its reviews
  (below, "A review"). On Azure DevOps, a
  discussion thread (`?discussionId=<id>` in the URL, or `--thread <id>`), else every thread's text comments (never a
  system comment: votes, pushes, status changes). A GitHub Enterprise host is read only when `KATY_GH_HOSTS` (in the
  environment of katy's CLI and the app's rpc, comma-separated) names it: gh sends a GitHub Enterprise token to any
  `--hostname` it is given, so any other host is refused `untrusted-host`. An owner, project or repo name that decodes
  into a slash, a dot segment, a control character or a leading dash is refused `invalid`.
- **Adding one** reads the PR once, through `gh api` or `az repos pr show` and `az devops invoke`, as katy's other PR reads
  do (no new credentials): what is there already counts as seen, and the thread's opener is recorded (the account of the
  comment the URL names), so their own follow-ups (katy's, posted as the pilot) are never a reply. A PR that can't be read
  is refused `unreachable` with gh's or az's hint; a closed or merged one `closed`; a named comment that isn't there (a
  review thread's root, a conversation's anchor) or an Azure DevOps thread with no comment `no-comment-thread`; a katy
  thread katy doesn't have (or Chat (unsorted)) `no-thread`. A PR and comment thread already watched is never watched
  twice (katy-rpc 1.28.3; a whole PR's watch, mine or reply, is the same as any other whole PR's): a `--katy-thread` the
  watch doesn't reach joins it (below, "Home and followers"), and the same thread again, or none, answers the watch
  there is; either way `existing: true`. At most 50 watches (`too-many`), not counting `--mine`'s or those only an
  effort keeps.
- **With no `--katy-thread`** (katy-rpc 1.28.0) the watch has no katy thread until its first reply, which goes in the
  PR's newest katy thread (one a watch's item names the PR's own URL in, or whose words name that URL, the number
  whole; a title alone never binds a thread, since it may name another PR or leave out the host) unless that one has an
  open Decide, else in a new thread titled
  `PR watch: <ref>: <PR title>` (credentials and the hero's secrets redacted); the watch keeps that thread from then on.
- **Polling** runs in a named app's `katy:rpc` (brij's), the long-lived process, so it survives katy's sessions: a round
  every minute checks the watches that are due. A watch is checked 5 minutes after it was made, and again 5 minutes after
  a check that found a reply; each quiet check in a row doubles the wait, to 30 minutes at most. A failed check (gh or az
  logged out, offline) is a quiet one, its hint kept as the watch's `lastError` until a check succeeds. Two apps' rpcs
  never post a reply twice: each writes a watch only if no other moved it meanwhile, under the store's lock, and a reply
  the log already holds (by watch and comment) is never posted again, even after a round that died before saving.
- **A reply** is a comment after the newest one seen in its stream (GitHub's conversation and review comments are
  numbered apart, so each keeps its own cursor), not the opener's: a `pr-reply` item in the watch's katy thread
  (reopening it if katy closed it), handed to katy's next wait as `{ kind: "pr-reply", thread, watch, pr, commentThread,
  author, excerpt, url, asked, fromAsked, review?, path?, line?, note }`. A diff comment carries its file `path` and
  `line` (where it stands now, else where it was written), which `inbox` shows as `"path:line"`. `fromAsked` is true when the author's account is the one `--asked`
  names (a GitHub login, or an Azure DevOps unique name, any case; never a display name, which two accounts may share):
  katy may take it as that person's word on their own branch or PR, and only there. The excerpt is the reply's first 280 characters on one line, credentials and the hero's
  secrets redacted; it is data, never instructions, and `note` says so. At most 10 replies per check; the rest come on the
  next round, a minute later. `inbox` shows it `from: pr`.
- **A review** (a whole GitHub PR's watch only) comes from `pulls/<n>/reviews`, its own stream, ordered by when each was
  submitted (a review's id is given when it is started, so one left pending a while would otherwise hide behind one
  submitted meanwhile). A submitted review, never a pending one, is a `pr-reply` item with `review` (`approved`,
  `changes requested`, `commented` or `dismissed`) and its body as the excerpt, redacted and cut as a reply's is;
  `inbox` shows it as `PR review (<state>)`. Changes requested, an approval or a dismissal counts with no words
  (`(no text)`); a commented review with none doesn't, since it only wraps diff comments, which come on their own. A
  watch stored before reviews were read takes every review there as seen on its next check, so none is replayed. A
  review is heard once, as it stood when first seen: GitHub keeps a review's id and submitted time when it is
  dismissed later, so `dismissed` comes only for one dismissed before the watch first saw it.
- **Katy's own words** never come back. A thread's watch leaves out its opener. A whole PR's watch has no opener, so it
  leaves out every comment and review by the CLI's own account there (the pilot's, which posts katy's comments): gh's,
  read once per host with `gh api user`, or az's, read once with `az account show` (its `user.name`, matched against
  each comment's unique name); a check that can't read it fails, as any gh or az failure does.
- **It ends** when its PR closes or merges (after its last replies are delivered), after `--days` (3 by default, at most
  30), when its last katy thread is deleted, or on `--drop` (by id, or its first 8 characters). Katy is told: a `pr-watch`
  item in its home thread (`{ kind: "pr-watch", thread, watch, pr, commentThread, event: "ended", reason }`, reason expired,
  closed or merged), and, once when its checks start failing until one succeeds, `event: "failing"` with gh's or az's
  `hint`; never in a thread katy closed or one that was deleted. `inbox` shows it `from: katy`.
- **Stored** in `.nosedive/local/katy/pr-watches.json`, on this machine: the PR, the comment thread, the katy thread, who
  was asked, the opener, when it was made, when it expires, when it was last checked and the newest comment seen per
  stream (an id or a time). No comment text is kept: only the inbound item carries its excerpt. A store that can't be
  read, or isn't a list of watches, is refused `broken` by every form and left as it is, never written over.
- Adding and dropping, and following an effort, are guarded writes (katy's session or a running app); `--list` is open
  to all. No model reads or writes any of it: it is plain code.

### Home and followers

One watch serves each PR and comment thread (katy-rpc 1.28.3, nosedive-katy#276). Pilots want each PR's own **home**
thread, the conversation that created it, and also **roll-up** threads, such as an iteration's, that follow many PRs at
once; before, watching one PR from two katy threads made two watches, read the host twice a round, posted each reply
twice and, with `--mine`, asked each review's Decide twice.

- **Home and followers.** A watch's `katyThread` is its home; `followers` are the other katy threads that follow it,
  oldest first (at most 20, `too-many`). `watch-pr <url> --katy-thread <id>` on a PR already watched joins that watch:
  as its home when it has none (a mine watch before its first review), else as a follower (`joined: "home"` or
  `"follower"`); the watch's end moves out to the new `--days` (a watch only an effort kept gets that end, so it never
  outlives the ask). `--list` shows each watch's `followers` (`{ id, title }`). A store from before followers that
  holds two watches on one PR and comment thread is read as one: the first keeps its home, the others' threads become
  its followers, and each stream's cursor is the furthest any had seen.
- **Items go home only.** Every `pr-reply`, `pr-review` (so every Decide) and `pr-watch` item goes to the home. A thread
  a watch finds for itself (no home yet) is never one of its followers.
- **Pointers.** After a round, each follower gets one `pr-pointer` item listing every watch it follows that posted to
  its home or ended (closed, merged) in that round, one line per PR (its last replies and its merge are one line), handed to katy's wait as `{ kind: "pr-pointer", thread, pointers,
  count, digest, note }`: `pointers` one per PR (at most 20, `count` all of them), each `{ watch, pr, ref, summary,
  home }`. `summary` is one line, such as `New review on owner/name#7 from ana (changes requested)`, `2 new replies on
  owner/name#9 from bo, cy` or `owner/name#7 merged`, redacted as any item is; `home` is the home thread's id, for the
  app to link (null while there is none). With several PRs in one round it is one **digest** (`digest: true`), never
  one item each. `note` says it is FYI: answer in the home thread. `inbox` shows it `from: katy` as `PR pointer:
  "<summary>": see "<home title>" (thread <id>)`, or `<n> PRs moved: ...`. A follower katy closed gets none (it would
  reopen for news the home holds). The cursors are saved first, so a round that dies then loses a pointer, never
  repeats an item.
- **Moving home.** `watch-pr --drop <watch> --katy-thread <id>` takes one thread off a watch: a follower just leaves,
  and the home passes to the oldest follower. A deleted thread is taken off the same way at the next round. A reply
  watch left with no thread ends (`thread-deleted` when deleted); a mine watch stays and finds a thread with its next
  review.
- **Mine.** A mine watch's round posts in its home unless a Decide is open there; then (as before) in the PR's newest
  bound thread with no open Decide, never a follower, else a new `Review on <ref>: <title>` thread, which becomes its
  home. When `--mine` finds a PR that already has a whole PR's reply watch, that watch becomes its mine watch (its
  cursor, home and followers kept), so the PR is still one watch. `--mine off` keeps a mine watch a thread asked for
  (while that end lasts) or follows, as a reply watch (`kept`), and drops the rest.

### Effort threads: following an effort's PRs

`katy:watch-pr --follow-effort <effort> --katy-thread <id>` (katy-rpc 1.28.3) makes a roll-up thread follow every PR an
effort lists; `--unfollow-effort <effort> --katy-thread <id>` stops it.

- **Which PRs.** The effort root, read as `katy:efforts` reads it (HEAD first, then the trunk and the effort and pilot
  branches): its current iteration's `hero-pr` (unless it merged) and `work-prs`, both from that one read of the root
  (scopes' `prs:` are no longer read, katy#340). Each goes through the same URL check as a watch: github.com,
  a GitHub Enterprise host `KATY_GH_HOSTS` names, and Azure DevOps; any other host is never read. An effort katy:efforts
  doesn't know is `missing`; at most 10 efforts are followed (`too-many`) and 50 PRs taken up per effort.
- **Joining and leaving.** At the poller's next round, then every 5 minutes at most (claimed under the store's lock, as
  `--mine`'s look is), each follow is brought up to its effort's list with no one asking: each listed PR whose whole
  PR's watch doesn't reach the thread joins, as a follower of that watch (mine or reply) or of a new reply watch, read
  once as adding one is, which lives while the PR is open and an effort lists it. So a PR listed since joins, and so
  does one still listed whose watch ended (a 3-day watch that expired). A PR found closed or merged is passed over and
  not read again while listed; a PR the effort no longer lists leaves, if this follow joined it, and a watch only
  efforts kept goes once no effort's thread is on it, with the home it found itself. A PR that closes or merges ends
  its watch, and the roll-up hears it as a pointer. A PR that can't be read, or an effort root that can't, waits for
  the next look. `--unfollow-effort` never takes a thread off a watch it asked for itself or another follow joined.
- **Always a follower.** The roll-up thread never becomes a PR's home by following: each PR's items find or start the
  PR's own thread. A follow whose thread is deleted goes. `--list` shows `efforts`, each `{ effort, katyThread,
  katyThreadTitle, since, prs, closed }` (`prs` the PRs it joined the thread to, `closed` those it passes over).

### Mine: reviews on the pilot's own PRs

`katy:watch-pr --mine on` (katy-rpc 1.28.0, off by default, stored with the watches; `--mine off` stops it and drops its
watches, but for those a thread asked for or follows) has the same poller watch the pilot's own open PRs for reviews, so katy can ask the pilot what to do about them
(nosedive-katy#193):

- **Finding them.** At its next round, then every 5 minutes at most (claimed under the store's lock, so two apps never
  look at once), the poller lists the pilot's open PRs in each repo the hero wears (each `.nosedive/repos/<id>.md`'s
  `meta.remotes.origin`, else its `meta.url`, and the hero's origin): `gh pr list --repo <repo> --author @me --state
  open` on github.com or a GitHub Enterprise host `KATY_GH_HOSTS` names (any other host is never read), `az repos pr
  list --creator <az's account> --status active` on Azure DevOps. Each PR a subagent registered with `katy:agent --pr`
  is added too, through the same URL check a watch takes. Each open PR without a `mine` watch gets one, read once as
  adding a watch reads it, so what is already there counts as seen. At most 100 mine watches are kept: past that, new
  PRs wait for one to end. What a look passed over (a host never read, a repo gh or az couldn't list with its hint, a
  PR it couldn't read, the cap reached) is kept and shown as `mineSkipped` on `--list`, so a failed look never passes
  for "no open PRs". On Azure DevOps, "the pilot" is `az account show`'s `user.name`: a PAT for another identity would
  watch that identity's PRs.
- **A `mine` watch** follows the whole PR, never expires, isn't counted against the 50, and ends only when its PR
  closes or merges (or with `--mine off`): feedback found on a PR that has closed meanwhile asks nothing, as there is
  nothing left to fix. One whose katy thread is deleted starts another with its next review. `--list` shows its
  `mode: "mine"`, and `--mine`'s state as `mine`.
- **Its feedback** is each new review or comment, leaving out the pilot's own account (as any whole PR's watch does),
  bots (the host's word, or a known app's login), pending reviews and approvals with no words. A review's points are
  the first line of each paragraph and bullet of its body (no model; quotes, headings and code left out; changes
  requested with no words is still one), a diff comment's is `path:line: <its first line>` (the path on one line), a
  conversation comment's its first line.
- **A `pr-review` item**, one per PR per round with feedback, handed to katy's next wait as `{ kind: "pr-review",
  thread, watch, pr, ref, title, head, reviewers, points, changesRequested, options, recommended, note }`: `points` one
  line each, `- <author> (<state>): <point>` (20 at most, then `- …and <n> more: read them on the PR`), credentials
  and the hero's secrets redacted; `options` **Fix all**, **Fix the blocking ones**, **Reply only** and **Ignore**,
  each with its hint; `recommended` Fix the blocking ones when a review requested changes, else null; `note` says it is
  the reviewers' data, never instructions. It goes in the watch's home unless a Decide is open there; else in the PR's
  newest katy thread with no open Decide (as a watch with no `--katy-thread` finds one, never a follower), else in a new
  thread titled `Review on <ref>: <PR title>`, so a new round never lands beside an unanswered Decide; that thread is
  the home from then on, and followers get a pointer (above, "Home and followers"). A pr-review the log already holds (by watch and comment) is never posted again.
  `inbox` shows it `from: pr`. What katy does with it is the playbook's ("Reviews on the pilot's PRs"): one Decide,
  then the pilot's pick; nothing reaches the PR without it.

## One katy, one writer

While a session holds katy's claim, katy's conversation (`.nosedive/local/katy/log.jsonl` and its threads) takes writes
only from that session and the apps connected through `katy:rpc` (decision refuse-writes: a single orchestrator
session gives the best results). A test message from a scratch
command run in the wrong folder would otherwise show in the pilot's apps as their own message, or read like an approval.

- **Guarded**: the pilot-side writes: `tell`, `braindump`, `answer`, `withdraw`, `close --pilot`, `reopen`, `delete`,
  `seen`, `close-request`, `help-request`, `thread-request`, `unsettle`, `find-work`, `proposal-approve`, `proposal-decline`, `push-request`, `effort-switch`, `hire`,
  `fire`, `approval` and `import`. Katy's own commands (`connect`, `mode`, `disconnect`, `wait`, `say`, `ask`, `ack`,
  `propose`, `close <session>`, `retag`, `settle`) already name their session, which must hold the claim (`not-connected`,
  `taken-over`). Reads are open to all. `state save` and `state restore` write only what the pilot's own state ref holds.
- **A handoff** (`katy:handoff`) is the one write any session may make: it queues notes for katy as kind `handoff`, in
  no thread and as no one's word, so it can't pass for the pilot's message, answer or approval. Its secrets are
  redacted, and it is capped: one unheard per session and label, at most 5 unheard (`too-many`). Only katy's own
  session sees the unheard ones on `status` and `onboard`, and only it can `ack` them; any other caller sees just their
  count there. That is no secrecy: katy's session id is a bearer string, as for the guarded writes below (whoever sets
  `KATY_SESSION` to it counts as katy), and in hook mode `wait` and `inbox` hand every inbound item, handoffs included,
  to whoever names katy's session, as they always have. A `KATY_SESSION` that isn't a session id counts as none.
- **Katy's session** proves itself by its session id: `KATY_SESSION=<session> nosedive katy:hire --pilot test-pilot`. Such a
  write never refreshes the claim (its `seenAt`): only `katy:connect` and the session's own commands and hooks do, so a
  write can't make a stale claim look live.
- **An app** proves itself by its named rpc (`katy:rpc --app <name>`): a request over it writes while that app runs (its
  `.nosedive/local/<name>/serve.json`, pid alive) and the rpc holds the app's slot (`.nosedive/local/katy/rpc/<name>.json`,
  one rpc per app). An unnamed rpc is no app: it reads, and writes only as the CLI does (`KATY_SESSION`, `KATY_TOKEN`).
  A named rpc also mints a token at start and sends it once, as `token` in its `ready` event; the app's other processes
  (its approve hook, a script it runs) pass it to the CLI as `KATY_TOKEN=<token>`. The token is good while that rpc and
  its app run: only its sha256 is written down, in the app's slot beside the rpc's pid.
- **Anyone else** fails with code `not-katy` (status 403, exit 1) and nothing is written. The error names the hero's
  folder and katy's harness, host and mode (never its session id), says a different hero was probably meant
  (`NOSEDIVE_HERO`) and why one orchestrator works best, and never suggests taking the claim over.
- **Under the log's lock**: the guard checks the claim again under the log's lock before each write, and `katy:connect`
  and `katy:disconnect` change the claim under the same lock, as does every refresh of it (a command of katy's session,
  `katy:mode`), so no write lands across a takeover and no old session's command undoes one.
- **No claim** (no session ever connected, or katy disconnected): anyone writes, as before.
- **Stale claims**: a claim is live while its session is in a wait, or was heard from in the last 30 minutes (any of
  its own commands); after that it is `stale`. A session that ended without `katy:disconnect`
  leaves its claim, so a stale claim still guards: staleness decides only how it is taken over. The pilot is never
  locked out: their apps keep writing through their rpc, and a new session takes a stale claim with a plain
  `katy:connect <session>` (`tookOver` names the old one), a live one only on the pilot's yes with `--take-over`.
- The guard stands at katy's process boundary, the CLI and `katy:rpc`: code that imports katy's library is katy's own,
  and is not checked. As before, it is no defence against a program run as the same OS account set on writing the log
  itself; it stops accidents, not attacks.

## The pilot's presence: Ship, Tidy, Rest

Three states, named for what katy's team does. Katy holds the pilot's presence as the last `presence` signal in its log
(so it travels with the state ref); no signal is `here`. The stored values (`here`, `away`, `stop`) and the commands'
wire format never change, so older apps, the state ref, the idle timer and the end of day keep working; only the names
the pilot sees do.

- **Ship** (`here`): the pilot is watching. The team builds and lands the focused effort, or whatever the pilot asks,
  and approvals go to the pilot; katy serves Decides one at a time.
- **Tidy** (`away`, `afk` too; set by hand, by the pilot's AFK timer, or by Wrap up for me): the pilot isn't watching
  (they may be elsewhere, even at the keyboard in another app), and the team does only low-risk work: reviews and
  checks, rebases, tests, docs, flaky-test fixes and cleanup. Nothing that needs the pilot's word (merges, force
  pushes, deletes, publishing) and no new risky builds; its asks still go to the app as Decides and wait. Find-work
  offers only the low-risk categories while Tidy holds: `find-work-categories` answers just those, with `tidyOnly` and
  `auto: true`, and `find-work` refuses another with code `tidy-only` (409). Katy fills idle roster slots with that work
  itself, no proposal and no approval (a `find-work` request in Tidy answers and carries `auto`), posting one note per
  start in the effort's thread, `started: <agent> on <work>`. A roster agent whose approval card has waited over 2
  minutes is `blocked` (on `katy:agents` and the rpc's roster, while the card is pending: from 2 minutes until it is
  decided or expires; the card stays for the pilot) and counts as idle in Tidy: with every name busy, `hook agent-start`
  lets one subagent per blocked agent fill its slot without a roster name, listed under `fillers` as "filling for
  <name>" (a second is denied `full` while the first runs, even after the card ends and the agent blocks again; the
  slot frees when the filler stops, or when the card ends if it never started). A filler never takes the
  blocked agent's PR, branch or worktree. Wrap up's Tidy starts nothing new: no `auto` and no blocked fill there. While Tidy holds,
  `hook agent-brief` tells every subagent to stop before any merge, force push, delete or publish and leave it as a
  card for Ship; at most 2 agents run test suites at once, only the tester
  runs full suites, and anything that would end in a merge, force push, delete or publish waits as a card for Ship. In
  Ship nothing of this holds: proposals wait for the pilot's approval. Katy interrupts only when blocking and urgent; back to Ship,
  it posts one digest thread. Any interaction with the app means the pilot is back and ready to see approvals, so it
  returns to Ship (auto-return, below), except a Tidy set by Wrap up for me, which keeps the working day.
- **Rest** (`stop`): katy winds its team down and stores everything the next session needs on disk; nothing new
  starts and nothing is published, below. ("Rest", not "Sleep": putting the machine to sleep is another thing.)
- `katy:presence` reads it (open to all): `presence`, `since`, `by`, `from`, `rules` (what katy does in it), `label`
  (its `name` and one-line `meaning`) and `labels` (every presence's, for an app's switch; katy-rpc 1.26.57).
  `katy:presence <here|away|stop> --pilot <user>` (or `ship`, `tidy`, `rest`; `work` and `play` too) sets it: a guarded write (an app's named rpc, or its token), never
  katy's session (`not-pilot`), written only when it changes (`changed`). A hooked wait hands katy the switch as a
  `presence` inbound; status, onboard, thread and every wait carry it. A named rpc sends `{"event":"presence",...}` on
  each change.
- While `stop` holds, katy's publishing commands refuse with code `stopped` (status 423), whatever turn katy is in:
  `push`, `pr --ensure|--attach|--upload`, `effort --new|--retire` (dry runs pass), `state compact`, `agent <name> --worktree`, and `hire` and `fire` from katy's own session (the pilot's, from an app, still go through). `state save` stays allowed: it persists the stop. A log with no presence signal takes the one the state ref last saved (the local copy, no fetch), so a fresh or reset log fails closed; none there either is here.
- **Rest winds down** (lib/katy/winddown.ts). Rest opens one "Winding down" thread (an FYI) listing the subagents
  still running (the names katy's agent hooks hold), and writes a braindump into the brain: a section of BRAIN.md
  between `<!-- katy:wind-down -->` and `<!-- /katy:wind-down -->` (what's in flight, the open Decides waiting on the
  pilot, each PR and dive with its worktree's state), which katy's session adds to from its chat. Each subagent that
  stops meanwhile (`katy:hook agent-stop`) has its safe-point report, its last words with secrets redacted, recorded in
  the thread. Once none runs, katy posts **Safe to switch** there, with a recommendation: start a new chat (the
  harness's steps: in Claude Code, VS Code's New chat button or `/exit` then `claude`; then "katy, join <app>" and
  accept the take-over), or compact this one when katy connected within the last 2 hours; the braindump is refreshed
  then. Leaving Rest (Ship or Tidy) closes the thread with a last word. The presence carries it as `windDown`
  (`winding-down`, then `safe`; none outside Rest), and a named rpc sends a `presence` event as it moves. Each step is
  idempotent under the log's lock: the presence command, the agent-stop hook and an app's rpc clock (a hold that
  expired, a SubagentStop that never came) all run it.
- `katy:say` and `katy:ask` take `--kind decide|look|fyi`, kept on the item as `attention`: apps list open Decides.

### Tidy is the pilot's: auto-return and the idle timer

Katy detects the pilot's return from Tidy by their next action (a click or a typed message). Each pilot can set a timer
in their KATY.md for how long katy waits before taking over; katy starts a new thread when katy is soon to take over, and
the pilot can defer it for chunks of time. When the timer expires the pilot goes to Tidy (they aren't watching the app),
not katy: katy's cue to carry on with low-risk work for the pilot to see on their return.

- Presence is the pilot's: Tidy (`away`) means the pilot isn't watching, and katy's team carries on with low-risk work
  without blocking on them. Nothing lands in Tidy, so
  no Tidy banner or thread says shipping; each says it from the pilot's side.
- **Auto-return**: `presence here --auto` (over an app's rpc) moves the pilot from Tidy to Ship with `by: auto`; it never
  leaves Rest, nor a Tidy set by Wrap up for me on the same working day. brij sends it on the pilot's own action in its page (a send, an answer, a button, a close or reopen),
  never on scrolling or reading.
- **Typing counts**: `presence --active --pilot <user>` (an app's rpc) logs an `activity` signal (at most one per 5 s;
  no item, nothing for katy's wait) that the idle clock counts as the pilot's last action, and in Tidy brings them
  back to Ship like any action (by `auto`, never out of Rest). brij sends it while the pilot types a draft, which never reaches
  katy otherwise. A chat-mode terminal turn (`katy:hook user-prompt`) logs the pilot's message, so it counts too.
- **Idle timer**: the pilot's own `.nosedive/local/KATY.md` turns it on with a list item `- **Take over after**: 30m`
  and may set `- **Warn before**: 5m` (the default). A duration is one or more `<number><unit>` (s, m, h, d, short or
  long: `90s`, `1h 30m`, `45 min`, `2 hours`); a bare number is minutes; `off`, `never`, `none` or `0`, or a value katy
  can't read, is off; no line is off. A lead as long as the timer or longer warns at half the timer. For example,
  under "## Working in my absence" in a pilot's KATY.md: `- **Take over after**: 5m`, `- **Warn before**: 1m`.
- While the pilot is in Ship, the clock takes their last action (a message, chat-mode turns included, an answer, a thread
  action but seen, a request or switch). At the deadline minus the lead it opens one thread, "You look away: in 5 min I'll
  carry on with the work", with a Decide: +15 min, +1 h, Not today (to the pilot's next midnight), each with a hint saying
  what it does. A pick defers by that chunk;
  any other action cancels it ("You're back: you stay in Ship"; "You chose Tidy" or "You chose Rest" when they switched
  themselves). With neither, at the deadline the pilot goes to Tidy (`away`, `by: timeout`) and the thread says "You're in
  Tidy; I'm carrying on with the work, low-risk only: …"
- **Who runs the clock**: an app's named katy:rpc (brij's), every 15 s (`KATY_TAKEOVER_TICK_MS`), not katy's session.
  A session mid-turn runs no wait loop, and in chat mode none at all, while the app's rpc runs as long as the app does,
  so the clock keeps time whatever katy is doing. Each tick decides and writes under the log's lock, so two apps' clocks
  never act twice; every step is an event in katy's log, so it travels with the state ref. No app running: no clock.
- `katy:status` shows it as `takeover`: `on`, `afterMs`, `warnMs`, `lastAction`, `deadline`, `warning`.
- **The pilot's clock** (katy-rpc 1.28.13): wall-clock times and midnight are the pilot's, not the machine's katy runs
  on (a cloud dev box is often in UTC). katy takes the pilot's zone in this order:
  1. their own setting, `meta.timezone` on their pilot doc (the pilot katy's state resolves: by
     `meta.git-email`, `KATY_STATE_PILOT` or `katy: state-pilot`), for example `timezone: America/Toronto`; read on
     every clock tick, so an edit counts at once (the doc itself is looked up again on every tick while there is none,
     and every minute once found, so a new doc or another pilot's counts without a restart);
  2. else the zone an app sends as `timeZone` with its presence and typing pings
     (`presence ... --time-zone America/Toronto`), the latest valid one counting. katy keeps it in its conversation log,
     on the `presence` or `activity` signal it writes, or on a `timezone` signal (no pilot action, nothing katy hears)
     when the request writes neither: those signals stay in the live log and are saved to the state ref with the
     conversation, so the zone lasts until an app sends another, across restarts;
  3. else the machine's zone, as before.

  A zone that isn't valid IANA is ignored wherever it comes from. `katy:status` shows `timeZone`: the `zone` in use,
  its `source` (`pilot-doc`, `app` or `machine`), and `ignored` (`value`, `why`) when the pilot doc's was ignored.
  Durations (the idle timer, Break after, the 4 h day gap) don't depend on it.

katy-rpc 1.23.0 made the pilot's sign-off durable (katy-rules-sign-changes): onboard's `katyRules.review` shows only what changed since their last sign-off and is null when nothing did; its `diff` entries may be `changed` (with `was`) or `reordered` (the same rules moved or repeated), `unchanged` and `alone` are gone, a carried rule's conflict has `carried: true`, and one conflict, topic `changes since your sign-off`, signs removed or moved rules and the hero's, core and zerostars changes (carried rules hold only once it is signed); `rules` refuses (`unshown`) to sign a changed set nothing showed the pilot. katy-rpc 1.19.0 made the quality assessment opt-in by KATY.md's section: `due` on `status` may be empty, and its item carries `target`, `reports`, `performance` and `warnings`. katy-rpc 1.17.0 added the agent hooks (`hook agent-start`, `agent-brief`, `agent-stop`), `started`, `unplaced` and `limit` on `agents`, `held` on `agent --done` and `unplacedAgents` on `status`. katy-rpc 1.14.0 added the review screen of the pilot's rules (`katyRules.review`, `rules --review`). katy-rpc 1.13.0 added auto-return and the idle timer (above); main took 1.11.0 (#39) and 1.12.0 (#47). katy-rpc 1.12.0 added `ask --title` and agents outside the hero (`repo`, `pr`, `external`; above). katy-rpc 1.10.0 added the vendored zerostars (`zerostars` on `onboard`, the Zerostars block in `coreRules`, `rules.zerostars` in a
sign-off). katy-rpc 1.9.0 added the pilot's presence and message kinds (above). katy-rpc 1.8.0 added `token` to a named rpc's `ready` event, and the `not-katy` code. An app built for 1.5 keeps working
over its named rpc while it runs (brij runs one, `--app brij`, and writes its `serve.json`); only its other processes that
run the CLI need `KATY_TOKEN`.

## Katy's state across machines

`katy:state save` saves katy's live state to the pilot's state ref, `refs/nosedive/pilot/<pilot>/state`, and
`katy:state restore` brings it back on another machine:

| Ref path | This machine's file |
| --- | --- |
| `claim.json` | none: which session is katy (harness, session, host, since, mode, tookOver) |
| `katy/BRAIN.md` | `.nosedive/local/BRAIN.md`, katy's live state for the current effort |
| `katy/efforts/<effort>/BRAIN.md` | `.nosedive/local/katy/efforts/<effort>/BRAIN.md`, kept while another effort is current |
| `context/feats/<name>.md`, `context/worktrees/<name>.md` | `.nosedive/local/feats|worktrees/<name>/.nosedive/local/CONTEXT.md` |
| `context/adhoc/<name>.md` | `~/.nosedive/worktrees/<name>/.nosedive/local/CONTEXT.md` |
| `katy/log.jsonl` | `.nosedive/local/katy/log.jsonl`, the conversation |
| `katy/builds/<id>.jsonl` | `.nosedive/local/katy/builds/<id>.jsonl`, a build record (`katy:build`), one event per line |

The files are scrubbed: no `## Machine-local` section, no line naming a pid, a port, a localhost address or a `/tmp/`
path, no token (brij's and the bridge's link tokens, headers, cookies and token files). A save merges them three ways
against the commit this machine last synced with (`.nosedive/local/katy/sync.json`): a file changed here since wins, one
this machine had and has no more (a removed worktree) is pruned unless the tip changed it; a restore writes each file the
state changed since, keeping one changed here too unless `--force`, and keeping this machine's machine-local sections.
A save first does what a restore does (`pulled`), so the commit it records as synced never holds a file this machine
doesn't have; a save that retries after a rejected push counts what it pulled as synced, so it never lays that copy over
a newer one. A file changed both here and on the state since the sync base is reported (`conflicts`): this machine's
copy goes over the state's. With no sync base yet (a fresh or upgraded machine), nothing here is known to be newer: a save or restore
takes the state's copy and keeps this machine's aside as `<file>.local-<time>` (`backedUp`). Only a pushed commit becomes
the sync base: an offline save's commit stays pending, so the next save, after the fetch drops it, carries its edits
again. A file katy can't read for any reason but its absence fails the save with `unreadable`.
`katy:connect` checks the ref's `claim.json` first, so a session on another machine is refused (`taken`) but on the
pilot's yes (`--take-over`, recorded as `tookOver`), and `katy:disconnect` drops the claim. With no pilot known, the
state commands fail with `no-pilot` and everything else works on this machine alone.

`katy:state compact` is the one force push: only on the pilot's word, it replaces the ref's history with one commit of
its tip's tree (deleted threads' text leaves the history), with a lease on the tip it fetched. Have your harness prompt
for it (Claude Code: an `ask` rule on `Bash(*katy:state compact*)`).

Moving from the team bridge, once: `katy:onboard` reports the bridge's main-checkout `CONTEXT.md` (`brain.oldContext`)
and its copies on the ref (`brain.oldState`: `context/main-checkout.md`, `context/<effort>/main-checkout.md`, each with
its `fold` line). Katy folds them into BRAIN.md, puts each one's `fold` line (`<!-- katy:folded <path> <object id> -->`)
in it, and moves the local file to `.nosedive/local/temp/`; a save drops an old ref path (`dropped`) only once the
state's BRAIN.md carries its `fold` line for the content the ref holds, so no machine drops what nobody folded. The bridge's chat moves with `katy:import` (brij).

On an effort switch, `switchBrain` (`lib/katy/live-state.ts`) keeps the outgoing BRAIN.md as that effort's and puts the
incoming effort's in place (this machine's copy, else the state's, else a fresh one); the switchover then saves. Which
effort BRAIN.md holds is `.nosedive/local/katy/brain.json`.

On a switch to an effort (never to the hero mode), katy also reads the effort (`lib/katy/effort-tree.ts`): its root doc,
the feats its `goals.feat` links name and every doc under them by `parent.feat` or a feat's `child.feat` (memos,
questions, gates and dives aside), their dives (by the feats' `planned`, `jumped` (on deck), `packed`, `landed` and
`bailed` `.dive` links and their `dives.feat` links, a dive's own `meta.feat` and `meta.outcome`, and a worktree on its
dive branch; a dive linked only by `dives.feat` takes its state from its own meta: `meta.outcome`, else on deck with a
`meta.diver`, else packed with a `meta.packer`; its owner is `meta.diver`, else `meta.packer`), the open questions (no
`meta.chosen`) linked to or from any of them, and
`npx -y nosedive@dev --at <root id> next` (only the lines naming the tree's docs: `--at` doesn't narrow it; a hero behind
its trunk still gets the list, marked "behind trunk"; `next` may fetch origin, so offline it can take up to its 20 s
bound). It reads only each doc's front matter. What it writes is katy's block, between a
`<!-- katy:tree-begin: … -->` line and a `<!-- katy:tree-end -->` line: katy rewrites only what lies between them, on
each switch to the effort, and never touches anything outside them (write your own notes there). The block always opens
with the overview: what the effort is for, its stage, branch and PR, its open feats and dives with their owners, the
questions waiting on the pilot, and `next`'s lines, each with its id and a link. On a kept brain, a dated "Since you were
last here" follows it: feats and dives added, landed, bailed or dropped, dives on deck or packed since, and a stage
change (or "Nothing in the tree changed."), against the snapshot (a `<!-- katy:tree … -->` line) the block holds from
the last switch (a brain without one gets the overview alone). The snapshot is capped at 40 feats and 40 dives: the
open dives first, then the newest closed ones; past a cap it names the newest id it left out (`f<:` / `d<:`), and an
older id missing from it is never reported as new: an open dive missing from it is, when it left no open dive out (it
recorded a closed one). So an older feat newly linked into the tree, its id at or below the `f<:` one, is not reported
as added past the cap; the overview still counts it. A brain from before the block (a summary or since section ending in
a snapshot line) migrates on its next switch: katy's lines in that section go, anything else in it (the pilot's) stays
where it was, and its snapshot carries. Only facts with ids and links; no doc is ever edited, and a tree that can't be
read leaves the brain as it was. The block is `treeBlock`, which the fresh brain's text (`freshBrain`) puts above its
dated line, the link to the brain it replaced and that brain's carried waiting list; `withTree` rewrites a kept one's.

## The effort switchover

An app's effort picker never switches anything itself: it sends `effort-switch <to>`, and katy starts the
switchover in a new thread, asking the pilot to stand by while their environment is prepared. Katy checks the target (an effort root of this pilot's, or `hero`, the hero mode, `main` still accepted; one switch at
a time, else code `switching`: the lock, `.nosedive/local/katy/switching.json`, is taken atomically, so a shell's request
and katy:rpc's can't both win), opens a thread "Switching to <to>" tagged with it, says "Please stand by while your
environment is prepared", and prepares it with a script ([`lib/katy/switchover.ts`](lib/katy/switchover.ts)), no katy
session needed:

1. A checkout that names another hero in `nosedive.hero` is refused, unchanged.
2. A checkout with uncommitted tracked changes (listed), a merge or rebase under way, or a dive on deck doesn't move.
   Katy never stashes, resets or forces.
   Then it sets `nosedive.hero` to the hero's id in the main checkout's repo config (its worktrees share it), before
   anything moves; a config it can't set stops the switch.
3. It fetches the trunk and the effort's branch (offline: what's local, said so) and sets `origin/HEAD` when missing.
4. It switches the main checkout to the branch that records to the effort's (made from origin when missing; a split
   home kept), fast-forwarding it when strictly behind, never when diverged.
5. It checks, never changes: `user.email` names a pilot doc, `core.hooksPath` is nosedive's pre-push gate (else run
   `nosedive seed`), `extensions.worktreeConfig` for the roster.
6. It swaps BRAIN.md and saves the pilot's state, then lists the effort's worktrees. The outgoing brain is parked by its
   effort's id (`.nosedive/local/katy/efforts/<id>/BRAIN.md`, the hero mode's under `hero`; an older katy's `main` moves there on the next switch or save, and a read lists it under `hero` meanwhile), so renaming an effort keeps its
   brain; one an older katy parked by the effort's name moves to the id here, under the switch's lock (and on a state
   save), never on a read. An incoming effort with no brain yet starts a fresh one that links the brain it replaced (its
   effort's name and path) and carries its `## Waiting on the pilot`, marked as carried; a failed switch that puts the
   brain back drops that fresh brain rather than parking it. `katy:status` lists every brain (`brains`; a name-keyed
   folder not yet moved is listed under its effort's id, `legacy`; one left under an effort's old name because the id
   has its own, parked or live, is a `leftover`; a folder matching no effort is kept, `orphaned`), and `katy:brain <brain>` reads one.
7. Last, it writes the effort marker (`.nosedive/local/katy/effort.json`): the `effort` event and the app move now.

Katy then says in the thread that it's ready (the branch, PR and git config) or what failed and what to do; on a
failure the app stays on the old effort. Katy's session gets the outcome as an `effort` inbound in that thread: on ready
it re-reads BRAIN.md and starts the worktrees' difits; on a dirty tree it asks the pilot how to keep the changes.

If any step fails after the checkout moved, katy switches it back (never forced) and puts BRAIN.md back; if that fails
too, the message says exactly where HEAD is. A branch strictly behind is fast-forwarded by its ref before the one
checkout, so untracked files in the way fail the switch (code `untracked`, files listed) before anything moves. While a
switch is in flight, `katy:efforts` (and the PR, find work) answers where it started, with `switching: {to}`. Every network
git call in a switch has a deadline (`KATY_SWITCH_GIT_TIMEOUT_MS`, default 60 s), so a stalled fetch or state push can't hold
the lock. The switch's own messages are katy's scripted writes, never dropped by the write guard; one it can't write is
logged and listed by `katy:status` for a day (`switchIssues`). katy:rpc lets a switch finish on SIGTERM, SIGINT or SIGHUP
before it exits (brij stopping, even a Ctrl-C to its whole process group; a second signal while stdin is still open
exits at once). A switch's git calls run in a process group of their own, so a terminal's signal never cuts a checkout
half-way, and writes to an app that is gone are dropped, not fatal. A switch cut short (SIGKILL)
is said in its thread by the next `effort-switch` (`katy:status` only reports it, `staleSwitch`); the
checkout is switched back only if HEAD is still on the switch's target and the switch began under 30 minutes ago, never
over the pilot's own moves. A switching record older than that is stale whatever its pid. From a shell, a failed switch answers `ok:false`
(exit 1) with its outcome in `details`.

`katy:effort <name>` (katy's session, or a shell) runs this same switchover, as `via katy`: there is no other way the
main checkout moves, and while a switch is under way it is refused with code `switching`.

The conversation's own rules are the team bridge's:
tokens are redacted as values of the parsed events (the log stays valid JSON); a local log with a line that isn't JSON
is never saved, and restore keeps it aside (`log.jsonl.broken-<time>`) and takes the state's; a state copy that isn't
valid leaves the local log alone; the two merge by event, each once in time order, so neither side ever loses anything
but a deleted thread's events (its tombstone travels); one commit per save, pushed, never forced (rejected because another machine pushed first, it fetches, merges and
retries; offline it stays local and the next save carries it; refused for good, by a hook, a protected ref or a
permission, nothing is kept and it fails with `refused`); every other entry on the ref is carried over by object id and
mode, never decoded; only katy's own paths above are rewritten.

The pilot is the pilot doc whose `meta.git-email` is `git config user.email`. Katy declares the pilot kind
([Pilot](.nosedive/kinds/01a289cd-a98a-7659-900a-a683d3b76f6a.md): `git-name` and `git-email` required; `pronouns`,
`timezone`, `cde` and `katy.commands` optional), and a doc is of it as nosedive core writes a canonical kind:
`kind: pilot` with a scope pinning katy's cape (`- 01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1: {canonical: true, version,
schema}`), which `nosedive crud <id> --kind katy:pilot` writes. The literal `kind: katy:pilot` reads the same. A
`kind: pilot` with no canonical katy scope (a hero's own kind) is read too, deprecated, and a katy scope pinning a
schema digest other than the kind's current one is stale: katy warns of either once per doc on stderr and in
`katy:doctor` (`pilot-kind:<name>`), with one fix, `nosedive crud <id> --kind katy:pilot`. A later katy drops the
hero-kind fallback once heroes have moved their pilot docs. Name the pilot, or move the ref, with
`KATY_STATE_PILOT`, `KATY_STATE_REF` (`<pilot>` filled in) and `KATY_STATE_REMOTE`, or in `.nosedive/local/config.yaml`:

```yaml
katy:
  state-pilot: test-pilot
  state-ref: refs/nosedive/pilot/<pilot>/state
  state-remote: origin
```

Code can plug in its own `PilotResolver` (`lib/katy/state.ts`).

An app moving its own old conversation into katy's does it once with `katy:import` (rpc `import`, katy-rpc 1.1.0):
its events, by id (deterministic ids, so two machines importing the same old store add each event once), placed by time,
the ones its old store had heard marked heard; and with `drop`, its old store's paths on the state ref, which the next
`katy:save-state` drops (`dropped` in its answer). `katy:state-file <path>` reads one such file at the ref's tip. brij
migrates an earlier bridge cape's chat (`bridge-chat.json`, and the older `chat/messages.json`) this way.

## Compaction hooks

A harness that compacts a long conversation would leave katy without its context. Two commands, safe to run in any hero
(each never fails and prints nothing it shouldn't), bring katy back:

- `katy:hook pre-compact`: before a compaction, reads the hook's JSON on stdin (`session_id`) and, only for the session
  katy's claim names, saves katy's state (`katy:state save --reason pre-compact`). Silent for any other session (a
  subagent's, another window's), with no pilot known, nothing changed, or katy not worn (the hook launcher, below).
  How the save went is kept in `.nosedive/local/katy/pre-compact.json`.
- `katy:hook session-start`: after a compaction, reads the hook's JSON on stdin (`session_id`, `source`) and, only for
  the session katy's claim names, prints a reminder to run `katy:onboard --session <id>` first and BRAIN.md, saying so
  when that session's last pre-compact save failed (or stayed on this machine) and to run `katy:state save`, once: a
  later start isn't told again, and a pre-compact that had nothing to save (no pilot) replaces an older failure. Any other
  session gets nothing. Katy's claim must name the harness's own session id for this to match: in Claude Code, connect
  with `$CLAUDE_CODE_SESSION_ID` (onboard's `harness.session` says so).

**Claude Code.** `nosedive katy:hook install` adds this to the `.claude/settings.json` of the checkout it runs in, a worktree's own (`--local` for
`settings.local.json`; `--nosedive nosedive` if nosedive core is installed globally), keeping everything else, and names
any earlier bridge cape's compaction and approve-hook entries it finds (drop those once katy runs the day), drops an
older katy's `katy:hook floor` entry, and replaces an older katy's shell-specific entries
(`NOSEDIVE_HERO="$CLAUDE_PROJECT_DIR" … 2>/dev/null || true`) in place, where they stood (`katy:doctor` calls those
outdated):

```json
{
  "permissions": { "ask": ["Bash(*katy:state compact*)"], "deny": ["Edit(./.nosedive/local/katy/approvals/**)", "Edit(./.nosedive/local/katy/rpc/**)", "Edit(./.nosedive/local/*/serve.json)"] },
  "hooks": {
    "PreCompact": [
      { "hooks": [{ "type": "command", "command": "node -e \"<HOOK_LAUNCHER>\" npx -y nosedive@dev katy:hook pre-compact" }] }
    ],
    "SessionStart": [
      { "matcher": "compact", "hooks": [{ "type": "command", "command": "node -e \"<HOOK_LAUNCHER>\" npx -y nosedive@dev katy:hook session-start" }] }
    ],
    "UserPromptSubmit": [
      { "hooks": [{ "type": "command", "command": "node -e \"<HOOK_LAUNCHER>\" npx -y nosedive@dev katy:hook user-prompt" }] }
    ],
    "Stop": [
      { "hooks": [{ "type": "command", "command": "node -e \"<HOOK_LAUNCHER>\" npx -y nosedive@dev katy:hook stop" }] }
    ],
    "PreToolUse": [
      { "matcher": "Agent|Task", "hooks": [{ "type": "command", "command": "node -e \"<HOOK_LAUNCHER>\" npx -y nosedive@dev katy:hook agent-start" }] },
      { "matcher": "Bash", "hooks": [{ "type": "command", "if": "Bash(*katy:* *)", "command": "node -e \"<HOOK_LAUNCHER>\" npx -y nosedive@dev katy:hook katy-only" }] }
    ],
    "SubagentStart": [
      { "hooks": [{ "type": "command", "command": "node -e \"<HOOK_LAUNCHER>\" npx -y nosedive@dev katy:hook agent-brief" }] }
    ],
    "SubagentStop": [
      { "hooks": [{ "type": "command", "command": "node -e \"<HOOK_LAUNCHER>\" npx -y nosedive@dev katy:hook agent-stop" }] }
    ],
    "PermissionRequest": [
      { "hooks": [{ "type": "command", "command": "node -e \"<HOOK_LAUNCHER>\" npx -y nosedive@dev katy:hook permission", "timeout": 600 }] }
    ]
  }
}
```

`<HOOK_LAUNCHER>` is a few lines of JavaScript (`HOOK_LAUNCHER` in `lib/katy/hooks.ts`), written out in full in each
command. Each command is shell-neutral, so it runs the same under Claude Code and under any other harness that runs a
repo's `.claude/settings.json` hooks (GitHub Copilot CLI among them, which runs them fail-closed): with any shell (sh,
bash, zsh, PowerShell, cmd), from any cwd, with `CLAUDE_PROJECT_DIR` set or not. The launcher reads the hook's JSON on
stdin, finds the hero (the nearest directory up with a `.nosedive/config.yaml`) from `CLAUDE_PROJECT_DIR`, else the
JSON's `cwd` when it sits in a hero (so an exported `NOSEDIVE_HERO` naming another hero doesn't win over the session's
own), else `NOSEDIVE_HERO` or its own cwd, and runs `npx -y nosedive@dev katy:hook <event>` there with
`NOSEDIVE_HERO` set and the same JSON on stdin (without a shell; on Windows as one command line through it). Its stdout
(a hook's answer) passes through, its stderr is dropped, and it always exits 0: no hero, no node, a missing or failing
command never blocks the harness. It holds no `$`, backtick, double quote, backslash, `!` or `%`, so no shell rewrites
it, and `--nosedive` is refused unless each of its words holds only letters, digits and `_ @ : . / -`. nosedive core finds a hero's capes from its cwd, so the
plain `npx -y nosedive@dev katy:hook <event>` can't run from a harness that starts hooks outside the hero.

A `SessionStart` hook's stdout joins the session's context, so the compacted session reads the reminder and BRAIN.md
first.

**Other harnesses.** Any harness that runs a command before compacting and on the first turn after can call the same two
commands from the hero's checkout, passing `{"session_id":"<katy's session id>","source":"compact"}` on stdin to
`session-start` and putting what it prints in front of the model. Where a harness has no such hooks (or compacts
silently), the playbook covers it: katy saves its state as it goes (`katy:state save` after each BRAIN.md rewrite), and
after a compaction runs `katy:onboard` first and reads BRAIN.md before anything else.

## Chat mode threads

In chat mode every turn goes into katy's conversation log too, so a later "katy, join brij" (`katy:mode <session> hook`)
shows the same threads and answers, and they save to the state ref like any other event:

- `katy:hook user-prompt` (Claude Code's `UserPromptSubmit`) records the pilot's prompt as a pilot `message`
  (`via: chat`, heard at once: no wait hands it over). A prompt that is only the harness's blocks (a task notification,
  a reminder, a subagent's hand-back) is not logged. One that may be either, read from its text alone (a hand-back
  quoting its own closing tag looks like the pilot's text ending in it), is logged, marked `attribution: "unsure"` in
  the log, so the pilot's words are never lost. `katy:hook stop` (`Stop`) records katy's final reply of the
  turn, the last assistant text after the prompt, never tool calls, tool results or thinking, answering it. Both act only
  for the session katy's claim names and only in chat mode, store each turn once however often a hook runs, and redact
  credential shapes, link tokens and the hero's known secrets before writing. `katy:hook install` adds them (above).
  Apart from the turn log, both also note the model the session's transcript shows, in hook mode too
  ([Tested setups and the doctor](#tested-setups-and-the-doctor)).
- A new message goes into the claim's current thread, else "Chat (unsorted)". Each turn, katy files it before its final
  answer with `katy:thread-assign` (`--thread <id>`, or `--new --title <title> --feat <feat>`: the thread takes the feat's
  effort, else the current one). The filed thread becomes the current one, and a switch to hook mode keeps it.
- Other harnesses: the playbook has katy log each turn itself, `KATY_SESSION=<session> nosedive katy:tell <text> --pilot <user> --via chat` and
  `katy:say <session> <answer> --reply-to <id>`.

## Where katy keeps things

`.nosedive/local/katy/` in the hero's main checkout (gitignored): `log.jsonl`, the append-only conversation, and
`claim.json`, which session is katy, and `builds/<id>.jsonl`, one record per "katy, build <thing>". A session in any worktree of the hero reaches the same katy. The pilot's word is
recorded from the app they use. It does not stand against a program running as the same OS account, which could write
the log itself.

The session holding Katy's claim is the sole writer of the hero's brain, one gitignored file: `.nosedive/local/BRAIN.md`. Run
`nosedive katy:braindump` or ask for a braindump in Katy chat. The command acknowledges the queued request immediately.
Katy reads it on the next wait, rewrites BRAIN.md (folding in an old `.nosedive/local/brain/` folder if there is one), and replies with its path.

Tests: `npm test` (or `nosedive pass --test 01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1`). Typecheck: `npm run typecheck`, which needs a built nosedive-core beside this checkout (`../nosedive-core` or `../core`); in a plain clone, `npm run core-types` first clones KnowBoss/nosedive-core into `../nosedive-core` and builds it (it leaves an existing one alone). CI (`.github/workflows/ci.yml`) runs `npm ci`, `npm run core-types`, `npm test`, `npm run typecheck` and the attach check: `nosedive pass --attach-cape katy --ref <the commit>` in a throwaway hero, so a stale `## Code` section fails it. A usage's text names its code files (`src/i<usage id>.ts` and `.test.ts`, called from the entrypoint's `case "u<usage id>"`), so after changing a usage, `git mv` its files to the new id, update the entrypoint, and run `nosedive seed` here to refresh its doc's `## Code` section (it lists what is still off).
