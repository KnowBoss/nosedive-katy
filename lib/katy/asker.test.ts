import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { makeHero } from "./test-hero.ts";

// Ported from team-nosedive's approve hook tests (capes/bridge/src/i7ae8d9a7….test.ts: "names the asker", "names a land's dive").

const FEAT = "01a25730-0000-7000-8000-0000000000f1";
const DIVE = "01a25738-2fdc-7c83-a0e0-9d0c8b6ab246";
const OTHER = "01a25738-2fdc-7c83-a0e0-9d0c8b6ab2b1";

function setup() {
	const hero = makeHero();
	const git = (cwd: string, ...args: string[]) => spawnSync("git", ["-C", cwd, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8" });
	git(hero, "config", "extensions.worktreeConfig", "true");
	writeFileSync(join(hero, "kb", `${FEAT}.md`), `---\nkind: goal\nid: ${FEAT}\nname: x.y.dev-workflow\n---\n\n# X\n`);
	writeFileSync(join(hero, "kb", `${OTHER}.md`), `---\nkind: dive\nid: ${OTHER}\nname: 6ab2b1.x.y\nmeta:\n  feat: ${FEAT}\n---\n`);
	git(hero, "add", "-A");
	git(hero, "commit", "-qm", "docs");
	// A roster worktree with its dive on deck, its doc only there.
	const wt = join(hero, ".nosedive", "local", "feats", "x.y");
	git(hero, "worktree", "add", "-q", "-b", `nosedive-0123456789ab-${DIVE}`, wt);
	writeFileSync(join(wt, "kb", `${DIVE}.md`), `---\nkind: dive\nid: ${DIVE}\nname: 6ab246.x.y\nmeta:\n  feat: ${FEAT}\n---\n`);
	git(wt, "config", "--worktree", "nosedive.agent", "maud-drake");
	// A subject repo under the worktree's workspace/.
	const subject = join(wt, "workspace", "repo");
	mkdirSync(subject, { recursive: true });
	git(subject, "init", "-q", "-b", "main");
	return { hero, wt, subject, git };
}

const ask = (hero: string, params: Record<string, unknown>) => runCommand("asker", params, { cwd: hero });

test("asker: the claiming session is KATY, even in a roster worktree; the feat and the dive on deck are named", async () => {
	const { hero, wt } = setup();
	await runCommand("connect", { session: "5c1f0a2b-katy", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	const me = await ask(hero, { cwd: wt, session: "5c1f0a2b-katy" });
	assert.deepEqual([me.name, me.kind, me.agent, me.long], ["KATY", "katy", "maud-drake", "KATY (claude-code session 5c1f0a2b)"]);
	assert.deepEqual([(me.feat as any).name, (me.dive as any).name, (me.dive as any).id, me.worktree], ["x.y.dev-workflow", "6ab246.x.y", DIVE, wt]);
	const main = await ask(hero, { cwd: hero, session: "5c1f0a2b-katy" });
	assert.deepEqual([main.name, main.feat, main.dive, main.worktree], ["KATY", null, null, hero]);
});

test("asker: a subagent in a roster worktree by its roster name, from a subject repo under it too; nosedive.feat and nosedive.dive win", async () => {
	const { hero, wt, subject, git } = setup();
	await runCommand("connect", { session: "5c1f0a2b-katy", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	const sub = await ask(hero, { cwd: subject, session: "5c1f0a2b-katy", "agent-id": "a04ed4ad38ae96b74", "agent-type": "general-purpose" });
	assert.deepEqual([sub.name, sub.kind, sub.worktree], ["maud-drake", "agent", wt]);
	assert.match(String(sub.long), /^maud-drake, a general-purpose subagent \(a04ed4ad\) of KATY \(claude-code session 5c1f0a2b\)$/);
	git(wt, "config", "--worktree", "nosedive.dive", OTHER);
	assert.equal(((await ask(hero, { cwd: wt, session: "5c1f0a2b-katy", "agent-id": "a1" })).dive as any).name, "6ab2b1.x.y", "nosedive.dive over the branch");
	// A land naming its dive: that dive, and its feat.
	const land = await ask(hero, { cwd: wt, session: "5c1f0a2b-katy", dive: DIVE });
	assert.deepEqual([(land.dive as any).name, (land.feat as any).id], ["6ab246.x.y", FEAT]);
});

test("asker: an unknown one: a subagent where no roster name works, another session, outside the hero", async () => {
	const { hero } = setup();
	await runCommand("connect", { session: "5c1f0a2b-katy", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	const bare = await ask(hero, { cwd: hero, session: "5c1f0a2b-katy", "agent-id": "b04ed4ad38ae96b74" });
	assert.deepEqual([bare.name, bare.kind, bare.feat], ["a subagent of KATY", "subagent", null]);
	const other = await ask(hero, { cwd: hero, session: "99999999-other" });
	assert.deepEqual([other.name, other.kind], ["session 99999999", "session"]);
	assert.equal((await ask(hero, { cwd: hero })).name, "a subagent of KATY", "no session at all");
	const outside = await ask(hero, { cwd: "/", session: "5c1f0a2b-katy", "agent-id": "c1" });
	assert.deepEqual([outside.name, outside.worktree, outside.agent], ["a subagent of KATY", null, null]);
	await runCommand("disconnect", { session: "5c1f0a2b-katy" }, { cwd: hero });
	assert.deepEqual([(await ask(hero, { cwd: hero, session: "5c1f0a2b-katy" })).kind, (await ask(hero, { cwd: hero, session: "5c1f0a2b-katy" })).katy], ["session", null], "no katy connected: just a session");
});

test("a session's short id is the hex after a harness prefix, else its first 8 characters", async () => {
	const { shortSession } = await import("./asker.ts");
	assert.equal(shortSession("claude-code-5c1f0a2b"), "5c1f0a2b");
	assert.equal(shortSession("codex-9e2d4410"), "9e2d4410");
	assert.equal(shortSession("5c1f0a2b-1111-4222-8333-444455556666"), "5c1f0a2b");
	assert.equal(shortSession("5c1f0a2b-katy"), "5c1f0a2b");
});

test("asker: a subagent working outside the hero (katy:agent recorded it) by its roster name, with its feat", async () => {
	const { hero, git } = setup();
	const { tempDir } = await import("./test-hero.ts");
	const cape = tempDir("katy-cape-");
	git(cape, "init", "-q", "-b", "work/x");
	mkdirSync(join(cape, "lib"));
	await runCommand("connect", { session: "5c1f0a2b-katy", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	await runCommand("agent", { name: "ada-stone", worktree: cape, feat: FEAT }, { cwd: hero });
	const sub = await ask(hero, { cwd: join(cape, "lib"), session: "5c1f0a2b-katy", "agent-id": "a04ed4ad38ae96b74" });
	assert.deepEqual([sub.name, sub.kind, sub.agent, sub.worktree, (sub.feat as any).name], ["ada-stone", "agent", "ada-stone", null, "x.y.dev-workflow"]);
});

test("asker: a clone nested in a hero checkout that katy:agent recorded names its own agent, not the checkout's", async () => {
	const { hero, wt, subject } = setup();
	await runCommand("connect", { session: "5c1f0a2b-katy", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	await runCommand("agent", { name: "ada-stone", worktree: subject, feat: FEAT }, { cwd: hero });
	const sub = await ask(hero, { cwd: subject, session: "5c1f0a2b-katy", "agent-id": "a1" });
	assert.deepEqual([sub.name, sub.agent, (sub.feat as any).name, sub.dive, sub.worktree], ["ada-stone", "ada-stone", "x.y.dev-workflow", null, wt], "not maud-drake, nor the worktree's dive on deck");
	// The worktree itself is still maud-drake's.
	assert.equal((await ask(hero, { cwd: wt, session: "5c1f0a2b-katy", "agent-id": "a1" })).name, "maud-drake");
});
