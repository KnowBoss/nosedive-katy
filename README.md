# nosedive-katy

Skills that make any agent session **katy**: the agent that wears [nosedive](https://www.npmjs.com/package/nosedive)'s
helm and orchestrates a hero. Tell a session "become katy" or "wear the helm" and it bootstraps the repo it is in.

## Skills

| Skill | What it does |
| --- | --- |
| [orchestrate](skills/orchestrate/SKILL.md) | Installs the latest nosedive, seeds the repo as a hero, attaches the helm cape and starts orchestrating. Main checkouts only, never a worktree. |

Helm is private: the machine's git needs read access to KnowBoss/nosedive-helm for the attach to work.

## Install

Claude Code, as a plugin (updates with the repo):

```
/plugin marketplace add KnowBoss/nosedive-katy
/plugin install katy@nosedive-katy
```

Any agent, with GitHub CLI (Claude Code, Codex, Cursor, Gemini CLI, Copilot and more):

```sh
gh skill install KnowBoss/nosedive-katy orchestrate --agent claude-code --scope user
```

or with the skills CLI: `npx skills add KnowBoss/nosedive-katy`.

## Try the bootstrap by hand

From the main checkout of the repo to orchestrate:

```sh
node skills/orchestrate/scripts/bootstrap.mjs [--no-install] [--root-kind <kind>] [--helm-remote <url>]
```
