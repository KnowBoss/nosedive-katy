---
name: braindump
description: Write down everything the next agent needs to carry the pilot's work on, in a nosedive hero that wears katy, in any harness (Claude Code, Codex, OpenCode, Copilot, Gemini). Use when the pilot says "braindump", "brain dump", "hand off", "write it all down" or the like, before a context runs out, and at the end of a long line of work.
---

# Braindump

The next agent knows nothing you know. Leave it two things, split by how long they matter:

- **Lasting knowledge goes in the hero's kb**, with `nosedive crud`: a decision and why, a spec, a gotcha anyone working
  the hero will hit again. Update the doc that already covers it before minting a new one.
- **Working state goes in the brain**: one gitignored file, `.nosedive/local/BRAIN.md` in the hero's primary checkout.
  Only the session holding katy's claim writes it.

## Who writes

Run `nosedive katy:status` in the hero (`npx -y nosedive` if `nosedive` is not on the PATH).

- **You are katy** (its `katy.session` is your session id): rewrite BRAIN.md yourself as the playbook from
  `nosedive katy:onboard` says, checking `katy:status` again right before you write, then tell the pilot its path.
- **Someone else is katy**: do not write BRAIN.md, and don't queue a braindump: katy's conversation takes writes only
  from katy's session and its apps, so `nosedive katy:braindump` from here fails with code `not-katy`. Leave katy your
  handoff notes (what you were doing, checkouts, branches, PRs, what is tested and what is not, and the steps left) in
  your report or the kb, say where, and tell the pilot to ask katy for a braindump in its session or in brij.
- **No one is katy** (`katy.state` is `disconnected`): do not write BRAIN.md. Run `nosedive katy:braindump`, which
  queues the request for the next katy, and leave your handoff notes as above.
- **The hero does not wear katy** (no action `katy:status`): tell the pilot, and leave your notes in the kb or your
  report instead.

## Rules

- Write facts you checked, with paths, ids and commands someone can run. Mark guesses as guesses.
- Say what is not done or not tested as plainly as what is.
- Quote the pilot's words for what they asked; never paraphrase a requirement into something narrower.
- No secrets: no tokens, passwords or keys. Name where one is found instead.
- Save work in progress on its branch first (where you may), so the brain points at something that exists.
