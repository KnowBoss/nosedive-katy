import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { checkDive, checkLand } from "./design-gate.ts";
import { addRootsLine, diverToken } from "./efforts.ts";
import { sh, team } from "./test-team.ts";

// The design-read-only check, ported with its tests from team-nosedive's land gate (kb/artifacts/01a2571c-….mjs): a
// design effort's dive fails it with a work-branch scope or a hero commit outside kb/, efforts/ and *.md; it passes
// otherwise, past design, and with no effort. katy:effort --check runs it as a land gate would.

/** katy:effort --check <dive>, as a gate script runs it: ok, or the refusal with its verdict. */
async function gate(dir: string, dive: string): Promise<{ ok: boolean; lines: string[] }> {
	try {
		const r = await runCommand("effort", { check: dive }, { cwd: dir, env: { ...process.env, KATY_STATE_PILOT: "test-pilot" } });
		return { ok: true, lines: (r.verdict as { lines: string[] }).lines };
	} catch (e) {
		const d = (e as { details?: { verdict?: { lines: string[] } }; code?: string }).details;
		assert.equal((e as { code?: string }).code, "design-read-only");
		return { ok: false, lines: d?.verdict?.lines ?? [] };
	}
}

test("design-read-only (katy:effort --check): fails a design effort's dive with a work-branch scope or code; passes docs only, past design, and with no effort; fails a dive that moves an effort's stage, at any stage", async () => {
		const t = team(1);
	try {
		const dir = t.machines[0]!.main;
		const git = (...a: string[]) => sh(dir, ...a);
		const diveId = "01a25720-0000-7000-8000-00000000d1fe";
		const email = git("config", "user.email");
		const effort = (stage: string | null) => `---\nkind: bridge:effort\nid: 01a25720-0000-7000-8000-0000000000ef\nname: alpha\ngist: "a"\nmeta:\n  pilot: test-pilot\n  branch: nosedive/effort/alpha\n${stage ? `  stage: ${stage}\n` : ""}---\n\n# Alpha\n`;
		const dive = (scopes: string) => `---\nkind: dive\nid: ${diveId}\nname: 00d1fe.alpha-goal\ngist: "d"\nscopes:\n${scopes}meta:\n  feat: x\n  diver: ${email}#000000000000\n---\n\n# D\n`;
		const cape = "  - 01a1b128-2c08-790f-80f4-e2c40a98bfcc:\n      canonical: true\n";
		/** A home branch recording to `upstream` (or none), the effort at `stage`, the dive with `scopes`, its jump, then `files`; on its dive branch. */
		const setup = (o: { upstream: string | null; stage: string | null; scopes: string; files: Record<string, string> }) => {
			git("switch", "-q", "--detach", "main");
			for (const b of git("for-each-ref", "--format=%(refname:short)", "refs/heads/").split("\n")) if (b && b !== "main") git("branch", "-q", "-D", b);
			git("switch", "-q", "-c", "home");
			mkdirSync(join(dir, "efforts", "alpha"), { recursive: true });
			writeFileSync(join(dir, "efforts", "alpha", "01a25720-0000-7000-8000-0000000000ef.md"), effort(o.stage));
			const cfgPath = join(dir, ".nosedive", "config.yaml");
			mkdirSync(dirname(cfgPath), { recursive: true });
			writeFileSync(cfgPath, addRootsLine(existsSync(cfgPath) ? readFileSync(cfgPath, "utf8") : "", "efforts/alpha/01a25720-0000-7000-8000-0000000000ef.md"));
			mkdirSync(join(dir, "kb"), { recursive: true });
			writeFileSync(join(dir, "kb", `${diveId}.md`), dive(o.scopes));
			git("add", "-A");
			git("commit", "-qm", "plan");
			if (o.upstream) {
				// Its upstream, set in config only: the gate reads the record target, never the remote.
				git("config", "branch.home.remote", "origin");
				git("config", "branch.home.merge", `refs/heads/${o.upstream}`);
			}
			const token = diverToken(git("rev-parse", "--show-toplevel"), "home", email);
			git("switch", "-q", "-c", `nosedive-${token}-${diveId}`);
			git("commit", "-q", "--allow-empty", "-m", "jump(00d1fe.alpha-goal): picked it up");
			for (const [p, text] of Object.entries(o.files)) {
				mkdirSync(dirname(join(dir, p)), { recursive: true });
				writeFileSync(join(dir, p), text);
			}
			git("add", "-A");
			git("commit", "-qm", "work");
		};
		const verdict = () => checkDive(dir, diveId);
		// Design (the default, no meta.stage), docs only, read-only scopes: passes.
		setup({ upstream: "nosedive/effort/alpha", stage: null, scopes: `${cape}  - 019db27c-8c00-7085-9e3c-745124afdfb2: {}\n`, files: { "kb/note.md": "n\n", "README.md": "r\n", "kb/artifacts/x.mjs": "//\n" } });
		let v = verdict();
		assert.equal(v.ok, true, v.lines.join("\n"));
		assert.match(v.lines.join("\n"), /effort alpha is at design; dive 00d1fe\.alpha-goal is read-only/);
		assert.equal((await gate(dir, diveId)).ok, true);
		// Design, a work-branch scope: fails, naming the repo.
		setup({ upstream: "nosedive/effort/alpha", stage: "design", scopes: `${cape}  - 019db27c-8c00-7085-9e3c-745124afdfb2:\n      work-branch: nosedive/effort/x\n`, files: { "kb/note.md": "n\n" } });
		v = verdict();
		assert.equal(v.ok, false);
		assert.match(v.lines.join("\n"), /scopes 019db27c-8c00-7085-9e3c-745124afdfb2 with a work-branch/);
		assert.equal((await gate(dir, diveId)).ok, false);
		// Design, code in the dive's commits: fails, naming the files.
		setup({ upstream: "nosedive/effort/alpha", stage: "design", scopes: cape, files: { "capes/bridge/src/x.ts": "export {};\n", "kb/note.md": "n\n" } });
		v = verdict();
		assert.equal(v.ok, false);
		assert.match(v.lines.join("\n"), /change 1 file outside kb\/, efforts\/ and \*\.md: capes\/bridge\/src\/x\.ts/);
		// Implement: the same dive passes.
		setup({ upstream: "nosedive/effort/alpha", stage: "implement", scopes: `${cape}  - 019db27c-8c00-7085-9e3c-745124afdfb2:\n      work-branch: nosedive/effort/x\n`, files: { "capes/bridge/src/x.ts": "export {};\n" } });
		v = verdict();
		assert.equal(v.ok, true, v.lines.join("\n"));
		assert.match(v.lines.join("\n"), /at implement, not design/);
		// No effort: the home branch records to a branch no effort root claims; passes cleanly.
		setup({ upstream: "nosedive/pilot/someone", stage: "design", scopes: `${cape}  - 019db27c-8c00-7085-9e3c-745124afdfb2:\n      work-branch: nosedive/effort/x\n`, files: { "capes/bridge/src/x.ts": "export {};\n" } });
		v = verdict();
		assert.equal(v.ok, true);
		assert.match(v.lines.join("\n"), /which no effort root claims: nothing to check/);
		// A dive's own commits move an effort's stage: fails at any stage, and with no effort current (Dan Stace, 2026-12-08:
		// "fail any dive whose own commits change an effort's stage").
		const ROOT = "efforts/alpha/01a25720-0000-7000-8000-0000000000ef.md";
		setup({ upstream: "nosedive/effort/alpha", stage: "implement", scopes: cape, files: { [ROOT]: effort("verify") } });
		v = verdict();
		assert.equal(v.ok, false, v.lines.join("\n"));
		assert.match(v.lines.join("\n"), /move effort alpha from implement to verify: a stage moves only as a separate, explicit change \(a dash decision\)/);
		assert.equal((await gate(dir, diveId)).ok, false);
		setup({ upstream: "nosedive/effort/alpha", stage: null, scopes: cape, files: { [ROOT]: effort("implement"), "kb/note.md": "n\n" } });
		v = verdict();
		assert.equal(v.ok, false, "design promoted inside the dive: refused, though HEAD reads implement");
		assert.match(v.lines.join("\n"), /move effort alpha from design to implement/);
		setup({ upstream: "nosedive/pilot/someone", stage: "implement", scopes: cape, files: { [ROOT]: effort("evaluate") } });
		assert.equal(verdict().ok, false, "with no effort current too");
		// The root changed but not its stage (an explicit `stage: design` where none was set is no move): passes.
		setup({ upstream: "nosedive/effort/alpha", stage: "implement", scopes: cape, files: { [ROOT]: effort("implement").replace('gist: "a"', 'gist: "b"') } });
		v = verdict();
		assert.equal(v.ok, true, v.lines.join("\n"));
		setup({ upstream: "nosedive/effort/alpha", stage: null, scopes: cape, files: { [ROOT]: effort("design") } });
		assert.equal(verdict().ok, true, "unset to design is no move");
		// Rebased-in changes are never the dive's own (dive a5b813, 2026-12-08: jumped at design, rebased onto a home that had
		// moved the effort to implement, it was refused as moving the stage itself). `onHome` commits on the home branch
		// after the jump, then the dive branch is rebased onto it.
		const rebaseOnHome = (files: Record<string, string>) => {
			const diveBranch = git("symbolic-ref", "--short", "HEAD");
			git("switch", "-q", "home");
			for (const [p, text] of Object.entries(files)) {
				mkdirSync(dirname(join(dir, p)), { recursive: true });
				writeFileSync(join(dir, p), text);
			}
			git("add", "-A");
			git("commit", "-qm", "on home meanwhile");
			git("switch", "-q", diveBranch);
			git("rebase", "-q", "home");
		};
		setup({ upstream: "nosedive/effort/alpha", stage: null, scopes: cape, files: { "kb/note.md": "n\n" } });
		rebaseOnHome({ [ROOT]: effort("implement") });
		v = verdict();
		assert.equal(v.ok, true, `a stage move rebased in from the home branch is not the dive's: ${v.lines.join("\n")}`);
		assert.match(v.lines.join("\n"), /at implement, not design/);
		setup({ upstream: "nosedive/effort/alpha", stage: null, scopes: cape, files: { "kb/note.md": "n\n" } });
		rebaseOnHome({ "capes/bridge/src/other.ts": "export {};\n" });
		v = verdict();
		assert.equal(v.ok, true, `code rebased in from the home branch is not the dive's: ${v.lines.join("\n")}`);
		setup({ upstream: "nosedive/effort/alpha", stage: "implement", scopes: cape, files: { [ROOT]: effort("verify") } });
		rebaseOnHome({ "kb/other.md": "o\n" });
		v = verdict();
		assert.equal(v.ok, false, "the dive's own stage move still fails after a rebase");
		assert.match(v.lines.join("\n"), /move effort alpha from implement to verify/);
		// No dive (an on-demand run): nothing to check.
		assert.equal(checkDive(dir, "").ok, true);
	} finally {
		t.done();
	}
});

test("design-read-only finds a katy:effort root wherever roots: puts it, and checkLand fails a design dive that lands a work branch", () => {
	const t = team(1);
	try {
		const dir = t.machines[0]!.main;
		const git = (...a: string[]) => sh(dir, ...a);
		const diveId = "01a25720-0000-7000-8000-00000000d2fe";
		const email = git("config", "user.email");
		const root = "teams/beta/01a25720-0000-7000-8000-0000000000bf.md";
		mkdirSync(join(dir, "teams", "beta"), { recursive: true });
		writeFileSync(join(dir, root), "---\nkind: katy:effort\nid: 01a25720-0000-7000-8000-0000000000bf\nname: beta\ngist: \"b\"\nmeta:\n  pilot: test-pilot\n  branch: nosedive/effort/beta\n---\n");
		writeFileSync(join(dir, ".nosedive", "config.yaml"), addRootsLine(readFileSync(join(dir, ".nosedive", "config.yaml"), "utf8"), root));
		writeFileSync(join(dir, "kb", `${diveId}.md`), `---\nkind: dive\nid: ${diveId}\nname: 00d2fe.beta-goal\ngist: "d"\nscopes:\n  - 019db27c-8c00-7085-9e3c-745124afdfb2: {}\nmeta:\n  feat: x\n  diver: ${email}#000000000000\n---\n`);
		git("add", "-A");
		git("commit", "-qm", "plan");
		git("switch", "-q", "-c", "home");
		git("config", "branch.home.remote", "origin");
		git("config", "branch.home.merge", "refs/heads/nosedive/effort/beta");
		git("switch", "-q", "-c", `nosedive-${diverToken(git("rev-parse", "--show-toplevel"), "home", email)}-${diveId}`);
		git("commit", "-q", "--allow-empty", "-m", "jump(00d2fe.beta-goal): picked it up");
		const v = checkDive(dir, diveId);
		assert.equal(v.ok, true, v.lines.join("\n"));
		assert.deepEqual([v.effort, v.stage], ["beta", "design"]);
		const land = checkLand(dir, { id: diveId, name: "00d2fe.beta-goal" }, [{ repoId: "019db27c-8c00-7085-9e3c-745124afdfb2", branch: "work/x" }]);
		assert.equal(land.ok, false);
		assert.match(land.lines[0]!, /lands 019db27c-8c00-7085-9e3c-745124afdfb2 to work\/x/);
		assert.ok(existsSync(join(dir, root)));
		assert.equal(dirname(root), "teams/beta");
	} finally {
		t.done();
	}
});
