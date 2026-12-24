import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EffortOpts } from "./efforts.ts";
import type { Runner } from "./pr.ts";
import { KATY_PILOT_SCOPE, tempDir } from "./test-hero.ts";
// Core's commit-subjects functions, which katy:push compacts and re-checks with.
import "./test-core.ts";

// The team commands' tests share this: a throwaway team of machines around a temp bare remote (never origin), and fake
// gh and az. No test reaches GitHub or Azure DevOps, and no PR is ever made.

// An effort switch quotes nosedive's `next` in the brain: never run in these tests (theirs pass a fake).
process.env.KATY_NEXT_RUN ??= "off";

export const PILOT = "test-pilot";
export const EMAIL = "test.pilot@example.com";
export const PILOT_ID = "01a25000-0000-7000-8000-000000000001";
export const HERO_ID = "01a25000-0000-7000-8000-0000000000ae";

export const sh = (dir: string, ...args: string[]) => {
	const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
	if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
	return r.stdout.trim();
};

/**
 * A team: a bare remote holding a seeded hero (its config, root and the test pilot's doc), and `machines` clones of it,
 * each with the pilot's email. `origin` names the URL the clones' origin says (a GitHub or Azure DevOps one, rewritten to
 * the bare remote with `insteadOf`, as a mirror is), else the bare remote's path. `config` is more of the hero's config,
 * after its `id` and `roots` (a hero's `commit-subjects`, say).
 */
export function team(machines = 1, origin?: string, opts: { config?: string } = {}) {
	const root = tempDir("katy-team-");
	const remote = join(root, "remote.git");
	spawnSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
	const seed = join(root, "seed");
	spawnSync("git", ["init", "-q", "-b", "main", seed]);
	mkdirSync(join(seed, "kb"));
	mkdirSync(join(seed, ".nosedive"));
	writeFileSync(join(seed, ".gitignore"), ".nosedive/local/\n");
	writeFileSync(join(seed, ".nosedive", "config.yaml"), `id: ${HERO_ID}\nroots:\n  - kb/${HERO_ID}.md\n${opts.config ?? ""}`);
	writeFileSync(join(seed, "kb", `${HERO_ID}.md`), `---\nkind: hero\nid: ${HERO_ID}\nname: testhero\ngist: "A hero for katy's team tests"\n---\n\n# testhero\n`);
	writeFileSync(join(seed, "kb", `${PILOT_ID}.md`), `---\nkind: pilot\n${KATY_PILOT_SCOPE}id: ${PILOT_ID}\nname: ${PILOT}\ngist: A pilot\nmeta:\n  git-email: ${EMAIL}\n---\n\n# Test pilot\n`);
	sh(seed, "-c", `user.email=${EMAIL}`, "-c", "user.name=Test", "add", ".");
	sh(seed, "-c", `user.email=${EMAIL}`, "-c", "user.name=Test", "commit", "-qm", "hero");
	sh(seed, "push", "-q", remote, "main");
	const list = Array.from({ length: machines }, (_, i) => {
		const main = join(root, `m${i}`);
		spawnSync("git", ["clone", "-q", remote, main]);
		sh(main, "config", "user.email", EMAIL);
		sh(main, "config", "user.name", "Test Pilot");
		if (origin) {
			sh(main, "config", "remote.origin.url", origin);
			sh(main, "config", `url.${remote}.insteadOf`, origin);
		}
		mkdirSync(join(main, ".nosedive", "local"), { recursive: true });
		const o: EffortOpts & { main: string } = { main, pilot: PILOT };
		return o;
	});
	return { root, remote, machines: list, done: () => rmSync(root, { recursive: true, force: true }) };
}

/** Commits files (and an empty commit with none) on the checkout's branch. */
export function commit(dir: string, subject: string, files: Record<string, string> = {}) {
	for (const [f, text] of Object.entries(files)) {
		mkdirSync(join(dir, f, ".."), { recursive: true });
		writeFileSync(join(dir, f), text);
	}
	sh(dir, "add", "-A");
	sh(dir, "commit", "-q", "--allow-empty", "-m", subject);
	return sh(dir, "rev-parse", "HEAD");
}

export type FakePr = { id: string; title: string; body: string; draft: boolean; branch: string; target: string; state: "open" | "merged" | "closed" };

/**
 * A fake gh and az holding PRs in memory, recording every call. Azure DevOps's list cuts a description at 400
 * characters, as the real one does. `fail` makes a verb fail with that stderr (`ENOENT` makes the CLI missing).
 */
export function fakeHost(start: FakePr[] = [], fail: Partial<Record<string, string>> = {}) {
	const prs = [...start];
	const calls: string[][] = [];
	const flag = (args: string[], f: string) => (args.includes(f) ? args[args.indexOf(f) + 1]! : "");
	const run: Runner = async (cmd, args, opts) => {
		// gh takes a PR body on stdin, as the real runner passes it: `--body-file -` to create, JSON for `gh api --input -`
		// to update. Never `--body`, a field or `gh pr edit` (it fails on GitHub's Projects (classic) deprecation).
		const patch = cmd === "gh" && args[0] === "api" && flag(args, "-X") === "PATCH";
		const patched = patch ? (JSON.parse(opts?.input || "{}") as { title?: string; body?: string }) : {};
		const bodyOf = (gh: boolean) => (gh ? (patch ? (patched.body ?? "") : (opts?.input ?? "")) : flag(args, "--description"));
		calls.push([cmd, ...args]);
		if (cmd === "gh" && args[0] === "pr" && args[1] === "edit") return { code: 1, stdout: "", stderr: "GraphQL: Projects (classic) is being deprecated in favor of the new Projects experience (repository.pullRequest.projectCards)" };
		if (cmd === "gh" && (args.includes("--body") || (args[1] === "create" && flag(args, "--body-file") !== "-") || (patch && (flag(args, "--input") !== "-" || args.some((a) => /^(-[fF]|--(raw-)?field)$/.test(a))))))
			return { code: 1, stdout: "", stderr: "fake gh: a PR body goes on stdin (--body-file -, or --input - to gh api), never on argv" };
		const verb = cmd === "az" ? (args[0] === "account" ? "token" : args[2]!) : patch ? "patch" : args[1]!;
		if (fail[verb] === "ENOENT" || fail[cmd] === "ENOENT") return { code: "ENOENT", stdout: "", stderr: "" };
		if (fail[verb]) return { code: 1, stdout: "", stderr: fail[verb]! };
		const gh = cmd === "gh";
		const json = (p: FakePr) => (gh ? { number: Number(p.id), title: p.title, body: p.body, isDraft: p.draft, url: `https://github.com/o/hero/pull/${p.id}`, state: p.state.toUpperCase(), headRefName: p.branch, baseRefName: p.target } : { pullRequestId: Number(p.id), title: p.title, description: p.body, isDraft: p.draft, status: p.state === "open" ? "active" : p.state === "merged" ? "completed" : "abandoned", sourceRefName: `refs/heads/${p.branch}`, targetRefName: `refs/heads/${p.target}` });
		if (verb === "token") return { code: 0, stdout: "tok\n", stderr: "" };
		if (verb === "list") {
			const head = flag(args, gh ? "--head" : "--source-branch");
			const base = flag(args, gh ? "--base" : "--target-branch");
			const state = gh ? ({ open: "open", merged: "merged", closed: "closed", all: "all" } as Record<string, string>)[flag(args, "--state")] : ({ active: "open", completed: "merged", abandoned: "closed", all: "all" } as Record<string, string>)[flag(args, "--status")];
			const hits = prs.filter((p) => p.branch === head && (!base || p.target === base) && (state === "all" || p.state === state));
			return { code: 0, stderr: "", stdout: JSON.stringify(hits.map((p) => (gh ? json(p) : { ...json(p), description: p.body.slice(0, 400) }))) };
		}
		if (verb === "show" || verb === "view") {
			const id = gh ? args[2]! : flag(args, "--id");
			const p = prs.find((x) => x.id === id);
			if (!p) return { code: 1, stdout: "", stderr: gh ? "no pull requests found" : "TF401180: The requested pull request was not found." };
			if (!gh && args.includes("--query")) return { code: 0, stderr: "", stdout: JSON.stringify(p.body) };
			return { code: 0, stderr: "", stdout: JSON.stringify(json(p)) };
		}
		if (verb === "create") {
			const p: FakePr = { id: String(41 + prs.length), title: flag(args, "--title"), body: bodyOf(gh), draft: true, branch: flag(args, gh ? "--head" : "--source-branch"), target: flag(args, gh ? "--base" : "--target-branch"), state: "open" };
			prs.push(p);
			return { code: 0, stderr: "", stdout: gh ? `https://github.com/o/hero/pull/${p.id}\n` : JSON.stringify({ pullRequestId: Number(p.id) }) };
		}
		if (verb === "update" || verb === "patch") {
			const id = gh ? (args.find((a) => /^repos\/[^/]+\/[^/]+\/pulls\/\d+$/.test(a))?.split("/").pop() ?? "") : flag(args, "--id");
			const p = prs.find((x) => x.id === id);
			if (!p) return { code: 1, stdout: "", stderr: gh ? "gh: Not Found (HTTP 404)" : "TF401180: The requested pull request was not found." };
			p.title = gh ? (patched.title ?? p.title) : flag(args, "--title");
			p.body = bodyOf(gh);
			return { code: 0, stdout: "{}", stderr: "" };
		}
		return { code: 1, stdout: "", stderr: `unexpected ${cmd} ${args.join(" ")}` };
	};
	return { run, calls, prs };
}

/**
 * A fake `gh` on PATH, for the CLI end to end: a node script answering `pr list` from a JSON file of PRs, and recording
 * its calls there. Returns the PATH to run with and the file.
 */
export function fakeGhOnPath(dir: string, prs: FakePr[] = []) {
	const bin = join(dir, "fake-bin");
	mkdirSync(bin, { recursive: true });
	const state = join(dir, "fake-gh.json");
	writeFileSync(state, JSON.stringify({ prs, calls: [] }));
	const script = `#!/usr/bin/env node
const fs = require("node:fs");
const file = ${JSON.stringify(state)};
const s = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2);
s.calls.push(args);
fs.writeFileSync(file, JSON.stringify(s));
const flag = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : "");
if (args[0] === "pr" && args[1] === "list") {
	const hits = s.prs.filter((p) => p.branch === flag("--head") && p.target === flag("--base") && p.state === flag("--state"));
	process.stdout.write(JSON.stringify(hits.map((p) => ({ number: Number(p.id), title: p.title, body: p.body, isDraft: p.draft, url: "https://github.com/o/hero/pull/" + p.id }))));
	process.exit(0);
}
process.stderr.write("fake gh: unexpected " + args.join(" ") + "\\n");
process.exit(1);
`;
	writeFileSync(join(bin, "gh"), script);
	chmodSync(join(bin, "gh"), 0o755);
	return { path: `${bin}:${process.env.PATH ?? ""}`, state };
}
