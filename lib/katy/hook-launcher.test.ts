import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HOOK_LAUNCHER, hookCommand } from "./hooks.ts";
import { makeHero, rosterHero } from "./test-hero.ts";

// The launcher every katy hook command starts with, run as a harness runs a hook: through a shell, from a cwd of the
// harness's choosing, with the hook's JSON on stdin, and with or without CLAUDE_PROJECT_DIR.

const shells = ["sh", "bash"].filter((shell) => spawnSync(shell, ["-c", "exit 0"]).status === 0);
const bare = (): NodeJS.ProcessEnv => {
	const env = { ...process.env };
	delete env.CLAUDE_PROJECT_DIR;
	delete env.NOSEDIVE_HERO;
	return env;
};

/** A command the launcher runs in place of nosedive: prints where it ran, NOSEDIVE_HERO and its stdin as JSON. */
function probe(code = "process.stdout.write(JSON.stringify({cwd:process.cwd(),hero:process.env.NOSEDIVE_HERO,stdin:require('fs').readFileSync(0,'utf8')}))"): string {
	const dir = mkdtempSync(join(tmpdir(), "katy-probe-"));
	writeFileSync(join(dir, "probe.cjs"), code);
	return `${process.execPath} ${join(dir, "probe.cjs")}`;
}

function run(shell: string, command: string, input: string, opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) {
	return spawnSync(shell, ["-c", command], { input, cwd: opts.cwd ?? "/", env: opts.env ?? bare(), encoding: "utf8" });
}

const launch = (rest: string) => `node -e "${HOOK_LAUNCHER}" ${rest}`;

test("the launcher holds nothing a shell would read: no $, backtick, double quote, backslash, ! or %", () => {
	assert.doesNotMatch(HOOK_LAUNCHER, /[$`"\\!%]/);
	assert.equal(hookCommand("stop"), `node -e "${HOOK_LAUNCHER}" npx -y nosedive@dev katy:hook stop`);
	assert.equal(hookCommand("stop", "  nosedive  "), `node -e "${HOOK_LAUNCHER}" nosedive katy:hook stop`);
	assert.equal(hookCommand("stop", "/opt/bin/nosedive --x @a:b_c.d"), `node -e "${HOOK_LAUNCHER}" /opt/bin/nosedive --x @a:b_c.d katy:hook stop`);
});

test("hookCommand refuses a nosedive command with a word a shell would read", () => {
	for (const nosedive of ["nosedive; rm -rf ~", "npx $(evil)", "a|b", "a&b", "a>b", "'nosedive'", "\"nosedive\"", "a`b`", "100%", "a!b", "C:\\nosedive", "", "   "]) {
		assert.throws(() => hookCommand("stop", nosedive), (error: Error & { code?: string }) => error.code === "bad-nosedive" && /--nosedive .* each word may hold only letters, digits and _ @ : \. \/ -/.test(error.message), nosedive);
	}
});

test("on Windows the launcher runs one command line through the shell: no DEP0190 warning (shell with args) on its stderr", () => {
	const hero = realpathSync(makeHero());
	const dir = mkdtempSync(join(tmpdir(), "katy-win32-"));
	// Node says it's Windows; it has no cmd.exe here, so the spawn fails, and the launcher still exits 0 with nothing said.
	writeFileSync(join(dir, "win32.cjs"), "Object.defineProperty(process,'platform',{value:'win32'})");
	const out = spawnSync(process.execPath, ["--require", join(dir, "win32.cjs"), "-e", HOOK_LAUNCHER, "npx", "-y", "nosedive@dev", "katy:hook", "stop"], { input: JSON.stringify({ cwd: hero }), cwd: "/", env: bare(), encoding: "utf8" });
	assert.deepEqual([out.status, out.stdout, out.stderr], [0, "", ""]);
});

for (const shell of shells) {
	test(`${shell}: from cwd / with no CLAUDE_PROJECT_DIR, finds the hero from the input's cwd and runs the command there`, () => {
		const hero = realpathSync(makeHero());
		mkdirSync(join(hero, "kb", "deep"), { recursive: true });
		const input = JSON.stringify({ session_id: "s", cwd: join(hero, "kb", "deep"), hook_event_name: "Stop" });
		const out = run(shell, launch(probe()), input);
		assert.deepEqual([out.status, out.stderr], [0, ""], "no warning (a deprecation among them) on the launcher's stderr");
		assert.deepEqual(JSON.parse(out.stdout), { cwd: hero, hero, stdin: input });
	});

	test(`${shell}: CLAUDE_PROJECT_DIR first, then the input's cwd when in a hero, then NOSEDIVE_HERO, then its own cwd`, () => {
		const hero = realpathSync(makeHero());
		const other = realpathSync(makeHero());
		const input = JSON.stringify({ cwd: other });
		const heroOf = (stdin: string, opts: { cwd?: string; env?: NodeJS.ProcessEnv }) => {
			const out = run(shell, launch(probe()), stdin, opts);
			assert.deepEqual([out.status, out.stderr], [0, ""]);
			return JSON.parse(out.stdout).hero;
		};
		assert.equal(heroOf(input, { env: { ...bare(), CLAUDE_PROJECT_DIR: hero, NOSEDIVE_HERO: other } }), hero, "the checkout the harness opened, where its capes are built");
		assert.equal(heroOf(input, { env: { ...bare(), NOSEDIVE_HERO: hero } }), other, "a session in hero B under a harness with no CLAUDE_PROJECT_DIR runs against B, whatever NOSEDIVE_HERO the pilot exported");
		assert.equal(heroOf(JSON.stringify({ cwd: "/" }), { env: { ...bare(), NOSEDIVE_HERO: hero } }), hero, "an input cwd in no hero is passed over for NOSEDIVE_HERO");
		assert.equal(heroOf(JSON.stringify({ session_id: "s" }), { env: { ...bare(), NOSEDIVE_HERO: hero } }), hero, "no input cwd: NOSEDIVE_HERO");
		assert.equal(heroOf(input, { env: { ...bare(), CLAUDE_PROJECT_DIR: "/" } }), other, "a CLAUDE_PROJECT_DIR in no hero is passed over");
		assert.equal(heroOf("not json", { cwd: join(hero, "kb") }), hero);
	});

	test(`${shell}: a feat worktree (its own tracked config.yaml) resolves as Claude Code's CLAUDE_PROJECT_DIR would`, () => {
		const { dir, a } = rosterHero();
		const main = realpathSync(dir);
		const feat = realpathSync(a);
		const heroOf = (stdin: string, env: NodeJS.ProcessEnv) => JSON.parse(run(shell, launch(probe()), stdin, { env }).stdout).hero;
		const deep = JSON.stringify({ cwd: join(feat, "kb") });
		assert.equal(heroOf(deep, { ...bare(), CLAUDE_PROJECT_DIR: main }), main, "Claude Code opened on the hero, an agent's cwd in a feat worktree: the hero");
		assert.equal(heroOf(deep, { ...bare(), CLAUDE_PROJECT_DIR: feat }), feat, "Claude Code opened on the feat worktree: the worktree");
		assert.equal(heroOf(deep, bare()), feat, "a session in the feat worktree, no CLAUDE_PROJECT_DIR: the worktree, its nearest hero");
		assert.equal(heroOf(JSON.stringify({ cwd: join(main, "kb") }), { ...bare(), NOSEDIVE_HERO: feat }), main, "a session on the hero: the hero, though NOSEDIVE_HERO names a worktree");
	});

	test(`${shell}: always exits 0 and prints nothing when it can't run katy (no hero, no command, a failing command)`, () => {
		const hero = realpathSync(makeHero());
		const input = JSON.stringify({ cwd: hero });
		const none = run(shell, launch(probe()), JSON.stringify({ cwd: "/" }));
		assert.deepEqual([none.status, none.stdout, none.stderr], [0, "", ""], "no hero anywhere");
		const missing = run(shell, launch("no-such-command-katy-test katy:hook stop"), input);
		assert.deepEqual([missing.status, missing.stdout], [0, ""], "the command is missing");
		const failing = run(shell, launch(probe("process.stderr.write('boom');process.exit(3)")), input);
		assert.deepEqual([failing.status, failing.stdout, failing.stderr], [0, "", ""], "the command fails: its stderr is dropped, as 2>/dev/null did");
		const empty = run(shell, launch(probe()), "");
		assert.equal(empty.status, 0, "no input at all");
	});

	test(`${shell}: a hook's deliberate answer, its stdout, passes through`, () => {
		const hero = realpathSync(makeHero());
		const answer = JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny" } } });
		const out = run(shell, launch(probe(`process.stdout.write(${JSON.stringify(answer)})`)), JSON.stringify({ cwd: hero }));
		assert.deepEqual([out.status, out.stdout, out.stderr], [0, answer, ""]);
	});
}
