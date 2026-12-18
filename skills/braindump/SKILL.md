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

Everything this skill writes stays inside the hero's checkout and under git or its gitignored `.nosedive/local/`: kb
docs, BRAIN.md, and handoff or braindump requests queued for katy (which katy's state saves to the hero's own git
remote, on the pilot's state ref). It touches nothing outside the hero, no system service, and nothing it writes can't
be read back or reverted.

## Who writes

Run `nosedive katy:status` in the hero (`npx -y nosedive@dev` if `nosedive` is not on the PATH).

- **You are katy** (its `katy.session` is your session id): rewrite BRAIN.md yourself as the playbook from
  `nosedive katy:onboard` says, checking `katy:status` again right before you write, then tell the pilot its path.
- **Someone else is katy**: do not write BRAIN.md, and don't queue a braindump: katy's conversation takes writes only
  from katy's session and its apps, so `nosedive katy:braindump` from here fails with code `not-katy`. Write your
  handoff notes (what you were doing, checkouts, branches, PRs, what is tested and what is not, and the steps left),
  then hand them to katy from a file: write them with your harness's own file-write tool to a draft of this session's
  own, `.nosedive/local/katy/drafts/handoff-<your work's short name>.md` in the hero (only files in that drafts dir are
  read; other sessions and katy write there too, so never a shared name such as `say.md` or `handoff.md`), and run one
  plain line a harness doesn't stop to ask the pilot about:

  ```sh
  nosedive katy:handoff --text-file handoff-<your work's short name>.md --from "<a few words for this session's work>"
  ```

  With no file-write tool, hand them over on stdin (`-`) through a quoted heredoc, so the shell runs nothing in them:
  `nosedive katy:handoff - --from "<label>" <<'EOF'`, your notes, then `EOF`.

  At most 8192 characters (lasting knowledge goes in the kb, not here); handing off again from this session (the same
  `KATY_SESSION`) under the same `--from` replaces your notes katy hasn't seen yet. `katy:status` shows you only how
  many handoffs wait: they are for katy only. Katy gets them as a handoff, never as the pilot's word: on its next wait in
  hook mode, on its next `katy:status` in chat mode. Tell the pilot you handed off (its `id`), and to ask katy for a
  braindump in its session or in brij if they want the brain refreshed now.
- **No one is katy** (`katy.state` is `disconnected`): do not write BRAIN.md. Run `nosedive katy:braindump`, which
  queues the request for the next katy, then write your notes and run `nosedive katy:handoff` with them as above: it
  waits for the next katy too. Tell the pilot you did both.
- A handoff carries information only: it can't answer katy's questions, approve anything or post into a thread, so
  don't write it as if it could. Anything that needs the pilot's word, ask the pilot.
- **The hero does not wear katy** (no action `katy:status`): tell the pilot, and leave your notes in the kb or your
  report instead.

## Rules

- Write facts you checked, with paths, ids and commands someone can run. Mark guesses as guesses.
- Say what is not done or not tested as plainly as what is.
- Quote the pilot's words for what they asked; never paraphrase a requirement into something narrower.
- No secrets: no tokens, passwords or keys. Name where one is found instead.
- Save work in progress on its branch first (where you may), so the brain points at something that exists.
