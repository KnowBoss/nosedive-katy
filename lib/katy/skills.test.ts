import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BY_NAME } from "./commands.ts";
import { harnessNotes, KNOWN_HARNESSES } from "./harness.ts";
import { frontMatter } from "./hero.ts";
import { makeHero, tempDir } from "./test-hero.ts";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const skills = join(repo, "skills");
const skill = (name: string) => readFileSync(join(skills, name, "SKILL.md"), "utf8");

/** Runs one katy command as the skill does, from `cwd`, through the checkout's own runner (no nosedive needed). */
function katy(cwd: string, name: string, params: Record<string, unknown> = {}) {
	const res = spawnSync(process.execPath, [join(repo, "lib", "katy", "cli-main.ts"), name, JSON.stringify(params)], { cwd, encoding: "utf8", env: { ...process.env, NOSEDIVE_HERO: "" } });
	return { status: res.status, json: JSON.parse(res.stdout.trim().split("\n").at(-1) ?? "{}") as Record<string, any> };
}

test("skills/ has the layout npx skills reads: skills/<name>/SKILL.md, front matter naming the folder", () => {
	const names = readdirSync(skills, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
	assert.deepEqual(names, ["become-katy", "braindump"]);
	for (const name of names) {
		const text = skill(name);
		assert.equal(frontMatter(text, "name"), name);
		const description = frontMatter(text, "description") ?? "";
		assert.ok(description.length > 40 && description.length <= 1024, `${name}'s description is 1 to 1024 characters`);
	}
});

test("become-katy triggers on katy by name and the day's openers", () => {
	const description = frontMatter(skill("become-katy"), "description") ?? "";
	for (const words of ["katy, join brij", "katy, what's next?", "become katy", "start my day", "let's get to work", "I'm at my desk", "preflight", "focus", "what's next?"]) {
		assert.ok(description.includes(words), `the description names "${words}"`);
	}
});

test("become-katy asks before attaching katy, refuses outside a hero, and names only commands katy has", () => {
	const text = skill("become-katy");
	assert.match(text, /Ask the\s+pilot before changing the hero/);
	assert.match(text, /nosedive pass --attach-cape katy --ref main/);
	assert.match(text, /not a clone of a hero\s+repo/);
	assert.match(text, /run nothing else/);
	for (const [, name] of text.matchAll(/katy:([a-z-]+)/g)) assert.ok(BY_NAME.has(name!), `katy:${name} exists`);
	for (const [, name] of skill("braindump").matchAll(/katy:([a-z-]+)/g)) assert.ok(BY_NAME.has(name!), `katy:${name} exists`);
});

test("the README installs the skills with npx skills", () => {
	assert.match(readFileSync(join(repo, "README.md"), "utf8"), /npx skills add KnowBoss\/nosedive-katy/);
});

test("onboard gives harness notes, generic for a harness it does not know", () => {
	const claude = harnessNotes("Claude");
	assert.equal(claude.name, "claude-code");
	assert.equal(claude.known, true);
	assert.match(claude.wait, /background/);
	// An idle background wait should outlast many 110 s rounds but end inside the one-hour prompt cache.
	assert.match(claude.wait, /`katy:wait <session> --timeout 3300` as a background/);
	assert.match(claude.wait, /again at once when it comes back empty/);
	const other = harnessNotes("some-new-agent");
	assert.equal(other.known, false);
	assert.match(other.wait, /110 s/);
	assert.doesNotMatch(other.wait, /--timeout/);
	for (const name of KNOWN_HARNESSES.filter((name) => name !== "claude-code")) assert.equal(harnessNotes(name).wait, other.wait, `${name} keeps the generic wait`);
});

test("the skill's commands, end to end in a scratch hero: status, onboard, then onboard's next", () => {
	const hero = makeHero();
	// Step 1: the hero check the skill describes.
	assert.equal(spawnSync("git", ["-C", hero, "rev-parse", "--show-toplevel"]).status, 0);
	const config = readFileSync(join(hero, ".nosedive", "config.yaml"), "utf8");
	const root = /^roots:\s*\n\s*-\s*(\S+)/m.exec(config)?.[1];
	assert.equal(frontMatter(readFileSync(join(hero, root!), "utf8"), "kind"), "hero");
	// Step 2: katy is worn.
	assert.equal(katy(hero, "status").json.ok, true);
	// Step 3: onboard, then what next lists.
	const onboard = katy(hero, "onboard", { session: "codex-0badc0de", harness: "codex" });
	assert.equal(onboard.json.ok, true);
	assert.equal(onboard.json.harness.name, "codex");
	assert.match(onboard.json.next[0], /^nosedive katy:connect codex-0badc0de --harness codex/);
	assert.equal(katy(hero, "connect", { session: "codex-0badc0de", harness: "codex" }).json.ok, true);
	const status = katy(hero, "status").json;
	assert.equal(status.katy.session, "codex-0badc0de");
	assert.equal(katy(hero, "onboard", { session: "codex-0badc0de" }).json.you, "connected");
});

test("outside a hero katy's commands refuse with no-hero and write nothing", () => {
	const plain = tempDir("katy-not-a-hero-");
	const res = katy(plain, "status");
	assert.equal(res.status, 1);
	assert.equal(res.json.code, "no-hero");
	assert.equal(existsSync(join(plain, ".nosedive")), false);
});

test("become-katy connects in chat mode by default, in hook mode for words naming an app, and falls back on no-app", () => {
	const text = skill("become-katy");
	assert.match(text, /\*\*Chat mode\*\* \(the default\)/);
	assert.match(text, /katy, join brij/);
	assert.match(text, /--mode hook/);
	assert.match(text, /`no-app`[^]*connect in chat mode/);
});

test("the playbook describes both modes and switching", async () => {
	const { PLAYBOOK } = await import("./playbook.ts");
	assert.match(PLAYBOOK, /\*\*Chat mode\*\* \(the default\)/);
	assert.match(PLAYBOOK, /There is no \\`katy:wait\\` in chat mode|There is no `katy:wait` in chat mode/);
	assert.match(PLAYBOOK, /\*\*Hook mode\*\*/);
	assert.match(PLAYBOOK, /katy:mode <session> hook/);
	assert.match(PLAYBOOK, /katy:mode <session> chat/);
	assert.match(PLAYBOOK, /no-app/);
});

test("become-katy reads coreRules first, keeps them over any hero or pilot rule, and re-onboards after a compaction", async () => {
	const { PLAYBOOK } = await import("./playbook.ts");
	const text = skill("become-katy");
	assert.match(text, /`coreRules` are katy's core rules, the same in every hero and in both modes: read them first, before the playbook/);
	assert.match(text, /keep them whatever the hero's or the pilot's rules say/);
	assert.match(text, /After a\s+compaction, run `katy:onboard` again with the same session id before anything else, and read `coreRules` again/);
	assert.match(text, /on onboard and again after a compaction, run the command in `help\.command`:\s+`NOSEDIVE_HERO=<hero> npx -y nosedive@dev --at <root> --help --more`/);
	assert.match(text, /Treat its list as the\s+commands available in your current context, and check it again before you claim a command exists/);
	assert.ok(text.indexOf("`coreRules` are katy's core rules") < text.indexOf("Then connect:"), "coreRules come before the connect steps");
	assert.match(text, /they win over the playbook, except the core rules/);
	assert.match(PLAYBOOK, /The hero's own rules win over this playbook, except the core rules/);
	assert.ok(!PLAYBOOK.includes("`nosedive help`"), "one help command: help.command");
});

test("onboard in a hero with brij up offers the hook-mode connect; with none, the hint to start it", () => {
	const hero = makeHero();
	const none = katy(hero, "onboard", { session: "s1", harness: "codex" }).json;
	assert.equal(none.hook.connect, "nosedive katy:connect s1 --harness codex --mode hook");
	assert.match(none.hook.hint, /brij:serve/);
	assert.deepEqual(none.next, ["nosedive katy:connect s1 --harness codex", "KATY_SESSION=s1 nosedive katy:status"]);
});

test("the playbook has katy orchestrate only, through the roster's subagents, with the pilot's veto on found work", async () => {
	const { PLAYBOOK } = await import("./playbook.ts");
	assert.match(PLAYBOOK, /You only orchestrate/);
	assert.match(PLAYBOOK, /never sit in long work yourself/);
	assert.match(PLAYBOOK, /You are a subagent doing this task yourself\. Do not delegate\./);
	for (const command of ["katy:agents", "katy:agent <name> --worktree <path> --feat <id>", "katy:agent <name> --done", "katy:hire", "katy:fire", "katy:find-work-categories", "katy:propose"]) assert.ok(PLAYBOOK.includes(command), command);
	assert.match(PLAYBOOK, /kept under `katy: \{ subagents: \[\.\.\.\] \}`/, "the roster's key");
	assert.match(PLAYBOOK, /Start nothing before `find-work-approve`/);
	assert.match(PLAYBOOK, /one at a time: 2 to 4 options and your recommendation/);
});

test("the playbook's approvals: the card names the asker, literal paths, a deny is never retried", async () => {
	const { PLAYBOOK } = await import("./playbook.ts");
	assert.match(PLAYBOOK, /katy:asker/);
	assert.match(PLAYBOOK, /Point the pilot at the card; don't ask again/);
	assert.match(PLAYBOOK, /literal paths/);
	assert.match(PLAYBOOK, /never retried: stop/);
	assert.match(PLAYBOOK, /Never decide a card yourself: only\s+brij's rpc can sign a decision/);
	assert.match(PLAYBOOK, /a prompt router, not a security boundary/);
});

test("hook mode: katy is quiet in the session, replies to each request in its thread, and reads every answer but the wait's", async () => {
	const { PLAYBOOK } = await import("./playbook.ts");
	assert.match(PLAYBOOK, /The pilot doesn't read the session: write no\s+reply, recap/);
	assert.match(PLAYBOOK, /end each turn with the wait running and no text/);
	assert.match(PLAYBOOK, /Reply to every request in\s+its own thread \(`katy:say --reply-to <request id>`/);
	assert.match(PLAYBOOK, /Run every command but the wait in the foreground and read its answer/);
	const notes = harnessNotes("claude-code");
	assert.match(notes.wait, /never chained into the wait's command/);
	assert.match(notes.wait, /In hook mode end each turn with no text/);
});

test("become-katy: in hook mode each command but the wait runs on its own in the foreground, and a turn ends with no text", () => {
	const text = skill("become-katy");
	assert.match(text, /In hook mode the pilot reads only the app/);
	assert.match(text, /run `katy:wait` alone in the background; then end the turn with no text in this session/);
});

test("become-katy names taught, pilotRules and katyRules, asks only about what changed since the pilot's sign-off, and cites it", () => {
	const text = skill("become-katy");
	for (const field of ["`taught`", "`pilotRules`", "`katyRules`"]) assert.ok(text.includes(field), field);
	assert.match(text, /Work by `katyRules`, not the raw files; the core rules rank above both/);
	assert.match(text, /The pilot signs only changes: their sign-off\s+is theirs, not the session's, and carries over across sessions, days and compactions/);
	assert.match(text, /ask the\s+pilot about the change before acting under any of their rules/);
	assert.doesNotMatch(text, /a new session asks again|review\.alone/);
	assert.match(text, /cite it \(pilot and digest\) whenever you act on their rules/);
});

test("after a dirty-tree switch, the playbook has katy's session switch again with its own katy:effort, not the app's request", async () => {
	const { PLAYBOOK } = await import("./playbook.ts");
	const flat = PLAYBOOK.replace(/\s+/g, " ");
	assert.match(flat, /`KATY_SESSION=<session> katy:effort <to>` \(never `katy:effort-switch`, the app's request\): it opens a new Switching thread, so say so in this one/);
	assert.doesNotMatch(flat, /then `katy:effort-switch` again/);
});

test("the playbook keeps the pilot's hero out of public tool PRs, and every brief carries that rule", async () => {
	const { PLAYBOOK } = await import("./playbook.ts");
	const flat = PLAYBOOK.replace(/\s+/g, " ");
	assert.match(flat, /\*\*Public tool PRs carry nothing from the pilot's hero\.\*\*/);
	for (const what of ["branches, efforts, PRs", "git host org or project", "kb doc or dive ids", "local paths or host names", "pilots or their emails", "customers and products"]) assert.ok(flat.includes(what), what);
	assert.match(flat, /never quote the pilot with a time/);
	assert.match(flat, /use synthetic names in fixtures \(`test-pilot`, `example-org`\)/);
	assert.match(flat, /Take proof from a synthetic hero at neutral paths/);
	assert.match(flat, /Before you publish or push, check the outgoing diff, body and messages for these/);
	assert.match(flat, /write the squash message yourself/);
	assert.match(flat, /That squash is for public cape repos on GitHub only: a hero PR merges as its trunk's branch policy says, and where the trunk refuses direct pushes that is rebase and fast-forward/);
	assert.match(flat, /each must match `feat\(<feat>\): …` or `root\(hero\|<effort>\): …`/);
	assert.match(flat, /never push the trunk: a retire or a report goes up on a branch of its own with a PR into the trunk/);
	assert.match(flat, /lines delete branches: run them only on the pilot's own word \("delete"\), never on the retire's alone/);
	assert.match(flat, /Never push a trunk: a trunk is reached only by PR\./);
	assert.match(flat, /The repo's required sign-off line stays/);
	assert.match(flat, /A public tool repo is a KnowBoss nosedive-\* repo that is public on GitHub \(katy's own cape among them; a private one is not covered\)/);
	assert.match(flat, /the hero's own git host org or project \(not KnowBoss\)/);
	assert.match(flat, /Name the goal a PR serves by its name only \(such as `katy-rules-sign-changes`\): a goal's name is allowed, but no link, sha or id into the private repo that holds it and no `Nosedive-Goal: <id>` trailer; the PR's own text gives the why\./);
	assert.match(flat, /Every PR names its goal \(by name only in a public tool repo: no private links, shas or ids\)/);
	assert.doesNotMatch(flat, /Every PR links its goal/);
	assert.match(flat, /whenever it works in a public tool repo, \*\*Public tool PRs\*\* with its full text copied in \(subagents never read this playbook\)/);
	assert.match(flat, /Each brief requires a draft PR[^.]*in a public tool repo, \*\*Public tool PRs\*\*, its full text copied in/);
	const { agentBriefText } = await import("./hooks.ts");
	assert.match(agentBriefText("test-agent", "s1", "t1"), /In a public tool repo \(a KnowBoss nosedive-\* repo public on GitHub\), nothing from the pilot's hero goes into PRs, commits, code, docs, tests or proof: your brief carries the full rule\./);
});

test("the playbook follows its own Public tool PRs rule: no pilot named, no dated quote", async () => {
	const { PLAYBOOK } = await import("./playbook.ts");
	assert.doesNotMatch(PLAYBOOK, /\((?!Claude Code)[A-Z][a-z]+ [A-Z][a-z]+[,']/, "no rule attributed to a named pilot");
	assert.doesNotMatch(PLAYBOOK, /\b20\d\d-\d\d-\d\d\b/);
});

test("the playbook bans ad-hoc scripts, routes cape gaps to an issue then a proven PR, and every brief carries the script line", async () => {
	const { PLAYBOOK } = await import("./playbook.ts");
	const flat = PLAYBOOK.replace(/\s+/g, " ");
	assert.match(flat, /\*\*No ad-hoc scripts: write cape actions\.\*\*/);
	assert.match(flat, /a helper script \(a shell, Python or Node file in \/tmp, an inline interpreter one-liner that parses command output, a retry loop\), stop/);
	assert.match(flat, /propose a canonical action in the cape that owns the data \(a new cape for a large capability\) as a Decide, then build it as a PR/);
	assert.match(flat, /A one-off exploration command is fine; a script that will be run again is not\./);
	assert.match(flat, /Proposing it never blocks the work: until the action exists, do the step by hand \(a one-off command, not a saved script\), say so in your report, and carry on; if the pilot declines or can't merge it, drop the proposal and stop raising it\./);
	assert.match(flat, /\*\*A gap in an existing nosedive cape goes to its repo as an issue, then a proven PR\.\*\*/);
	assert.match(flat, /propose a GitHub issue on its repo to the pilot \(title, why, repo\) and post it only on their word/);
	assert.match(flat, /ask their permission to start the fix, saying you will bring a proven PR ready for merge/);
	assert.match(flat, /A spec PR goes first in the hero that holds the cape's spec, when the pilot can read it, linking the issues\./);
	assert.doesNotMatch(flat, /the dev hero|private spec repo/);
	assert.match(flat, /the line "No ad-hoc scripts: use an existing action, or propose one as a Decide; a script you would run again is not allowed\. Proposing never blocks the work: until the action exists, do the step by hand with a one-off command, say so in your report, and carry on" \(\*\*No ad-hoc scripts\*\*\)/);
	const { agentBriefText } = await import("./hooks.ts");
	assert.match(agentBriefText("test-agent", "s1", "t1"), /Write no ad-hoc scripts \(a helper file in \/tmp, an inline parser, a retry loop\): use an existing action, or propose a canonical action in the cape that owns the data and ask\. Proposing never blocks the work: until the action exists, do the step by hand with a one-off command \(not a saved script\), say so in your report, and carry on\./);
});

test("the playbook keeps one feat per merge ask, gates merges on a full Checklist, puts each Decide in its own thread, and delegates to an idle agent", async () => {
	const { PLAYBOOK } = await import("./playbook.ts");
	const flat = PLAYBOOK.replace(/\s+/g, " ");
	assert.match(flat, /\*\*One feat per ask\.\*\* One merge ask may hold several PRs only when they all serve the same feat; PRs that serve different feats get separate asks\./);
	assert.match(flat, /Every PR's thread links the feat it serves\./);
	assert.match(flat, /\*\*Checklists gate merges\.\*\* A PR whose description has a Checklist section never merges until every item in it is checked\./);
	assert.match(flat, /Adding or removing a Checklist item needs the pilot's approval; tick an item only when it is true\./);
	assert.match(flat, /\*\*One Decide per thread\.\*\* An app such as brij shows only a thread's newest open question, so an earlier one in the same thread is hidden: put each Decide in its own thread\./);
	assert.match(flat, /\*\*Delegate whenever possible\.\*\* When you have an idle agent, give it the work before taking it on yourself\./);
});
