import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { createEffort, switchEffort } from "./efforts.ts";
import { MMDC_MISSING, mmdcRenderer, splitCommand } from "./diagram.ts";
import { ADO_RESOURCE, attachmentMarkdown, attachmentName, azProvider, cliHint, docUrl, ghProvider, parseOrigin, providerFor, type Runner } from "./pr.ts";
import { commit, fakeGhOnPath, fakeHost, type FakePr, sh, team } from "./test-team.ts";

// The PR provider (goal katy-pr-provider): gh for GitHub, az for Azure DevOps, chosen by origin. Every CLI here is a
// fake (test-team.ts), every remote a temp bare repo: no real PR is looked up or made.

const GH = "git@github.com:o/hero.git";
const ADO = "https://dev.azure.com/example-org/example-project/_git/nosedive";
const pr = (o: Partial<FakePr> & { id: string; branch: string }): FakePr => ({ title: "t", body: "b", draft: false, target: "main", state: "open", ...o });

test("providerFor follows origin's URL, gh for GitHub and az for Azure DevOps, overridable; anything else is a hint", () => {
	for (const url of [GH, "https://github.com/o/hero.git", "ssh://git@github.com/o/hero"]) assert.equal(providerFor(url).provider?.name, "gh", url);
	for (const url of [ADO, "example-org@vs-ssh.visualstudio.com:v3/example-org/example-project/nosedive", "https://example-org.visualstudio.com/example-project/_git/nosedive"]) assert.equal(providerFor(url).provider?.name, "az", url);
	const foreign = providerFor("git@gitlab.com:o/hero.git");
	assert.equal(foreign.provider, null);
	assert.match(foreign.provider ? "" : foreign.hint, /neither Azure DevOps nor GitHub \(set katy: pr-provider/);
	const ghe = providerFor("git@github.acme.dev:team/hero.git", { override: "gh" });
	assert.deepEqual(ghe.provider?.origin, { host: "github", owner: "team", repo: "hero", hostname: "github.acme.dev" });
	assert.match(String((providerFor("git@gitlab.com:o/hero.git", { override: "az" }) as { hint: string }).hint), /isn't an Azure DevOps URL/);
	assert.match(String((providerFor(GH, { override: "svn" }) as { hint: string }).hint), /isn't one katy knows/);
	assert.match(String((providerFor(null) as { hint: string }).hint), /no origin remote/);
	assert.deepEqual(parseOrigin(ADO), { host: "ado", org: "example-org", project: "example-project", repo: "nosedive" });
});

test("a missing or logged-out CLI is a status with a hint, never a throw", async () => {
	const gh = ghProvider({ host: "github", owner: "o", repo: "hero" }, fakeHost([], { gh: "ENOENT" }).run);
	const missing = await gh.find("b", "main");
	assert.deepEqual([missing.status, missing.provider], ["unknown", "gh"]);
	assert.match(missing.hint!, /gh CLI isn't installed/);
	const out = await ghProvider({ host: "github", owner: "o", repo: "hero" }, fakeHost([], { list: "To get started with GitHub CLI, please run:  gh auth login" }).run).find("b", "main");
	assert.match(out.hint!, /gh isn't logged in: run gh auth login/);
	const az = azProvider({ host: "ado", org: "a", project: "p", repo: "r" }, fakeHost([], { list: "ERROR: Please run 'az login' to setup account." }).run);
	assert.match((await az.find("b", "main")).hint!, /az isn't logged in: run az login/);
	assert.match((await az.merged("b", "main")).hint!, /az isn't logged in/);
	assert.match(cliHint("az", { code: "TIMEOUT", stderr: "" }), /az timed out/);
});

test("gh: find, get, merged, create (a draft) and update, through gh pr", async () => {
	const host = fakeHost([pr({ id: "7", branch: "b" }), pr({ id: "8", branch: "old", state: "merged" })]);
	const gh = ghProvider({ host: "github", owner: "o", repo: "hero" }, host.run);
	const found = await gh.find("b", "main");
	assert.deepEqual([found.status, found.id, found.url], ["open", "7", "https://github.com/o/hero/pull/7"]);
	assert.equal((await gh.find("none", "main")).status, "none");
	const got = await gh.get("8");
	assert.deepEqual(got.ok && [got.pr.state, got.pr.branch, got.pr.target], ["merged", "old", "main"]);
	assert.match((await gh.get("99")) .ok ? "" : ((await gh.get("99")) as { hint: string }).hint, /no PR 99 in o\/hero/);
	assert.deepEqual(await gh.merged("old", "main"), { merged: true, id: "8" });
	assert.deepEqual(await gh.merged("b", "main"), { merged: false });
	const made = await gh.create("c", "main", "T", "B");
	assert.deepEqual(made, { ok: true, url: "https://github.com/o/hero/pull/43", id: "43" });
	assert.ok(host.calls.at(-1)!.includes("--draft"));
	assert.deepEqual(await gh.update("43", "T2", "B2"), { ok: true, id: "43" });
	assert.equal(host.prs.find((p) => p.id === "43")!.title, "T2");
	await assert.rejects(gh.upload("43", "a.png", Buffer.from("x")), /GitHub has no API to attach a file/);
	const ghe = ghProvider({ host: "github", owner: "t", repo: "h", hostname: "github.acme.dev" }, host.run);
	await ghe.find("b", "main");
	assert.ok(host.calls.at(-1)!.includes("github.acme.dev/t/h"), "a GitHub Enterprise repo as HOST/OWNER/REPO");
});

test("az: the whole description through az repos pr show, get, merged, and an upload with az's token (reused when the same bytes are there)", async () => {
	const long = "x".repeat(600);
	const host = fakeHost([pr({ id: "5", branch: "b", body: long }), pr({ id: "6", branch: "done", state: "merged" })]);
	const az = azProvider({ host: "ado", org: "example-org", project: "example-project", repo: "nosedive" }, host.run, (async (url: string, init: { headers: Record<string, string> }) => {
		assert.equal(init.headers.Authorization, "Bearer tok");
		if (url.includes("reused")) return { status: 409, ok: false } as Response;
		return { status: 201, ok: true, json: async () => ({ url: "https://att/1" }) } as unknown as Response;
	}) as unknown as typeof fetch);
	assert.equal((await az.find("b", "main")).body!.length, 400, "the list cuts it");
	assert.deepEqual(await az.description("5"), { ok: true, body: long });
	const got = await az.get("6");
	assert.deepEqual(got.ok && [got.pr.state, got.pr.branch, got.pr.url], ["merged", "done", "https://dev.azure.com/example-org/example-project/_git/nosedive/pullrequest/6"]);
	assert.deepEqual(await az.merged("done", "main"), { merged: true, id: "6" });
	const up = await az.upload("5", "/x/flow chart.png", Buffer.from("png"));
	assert.equal(up.url, "https://att/1");
	assert.equal(up.markdown, `![${attachmentName("/x/flow chart.png", Buffer.from("png"))}](https://att/1)`);
	assert.ok(host.calls.some((c) => c.join(" ").includes(`get-access-token --resource ${ADO_RESOURCE}`)));
	assert.equal((await az.upload("5", "/x/reused.mp4", Buffer.from("v"))).reused, true);
	assert.match(attachmentMarkdown("a-clip.mp4", "u"), /^\[a-clip\.mp4\]\(u\)$/, "a clip is a link");
	await assert.rejects(azProvider({ host: "ado", org: "a", project: "p", repo: "r" }, fakeHost([], { token: "Please run az login" }).run).upload("1", "a.png", Buffer.from("x")), /az has no Azure DevOps token/);
});

/** A team on a GitHub origin (rewritten to the bare remote), on effort alpha with one feat commit pushed. */
async function onAlpha() {
	const t = team(1, GH);
	const o = t.machines[0]!;
	await createEffort(o, "alpha");
	await switchEffort(o, "alpha");
	commit(o.main, "feat(chat.x): threads", { "chat.txt": "threads\n" });
	sh(o.main, "push", "-q", "origin", "HEAD:refs/heads/nosedive/effort/alpha");
	return { t, o };
}

test("katy:pr --ensure makes the effort's PR on gh and records it as the effort's hero-pr; katy:pr shows it from the cache", async () => {
	const { t, o } = await onAlpha();
	try {
		const host = fakeHost();
		const env = { cwd: o.main, run: host.run };
		const dry = await runCommand("pr", { ensure: true, "dry-run": true }, env);
		assert.equal((dry.pr as { action: string }).action, "would-create");
		const r = await runCommand("pr", { ensure: true }, env);
		const made = r.pr as { action: string; id: string; heroPr: { written: boolean } };
		assert.deepEqual([made.action, made.id, made.heroPr.written], ["created", "41", true]);
		assert.equal(host.prs[0]!.title, "effort alpha: chat", "the effort's root is no feat: its mint is root(alpha)");
		const root = sh(o.main, "ls-files", "efforts");
		assert.match(readFileSync(join(o.main, root), "utf8"), /^ {2}current-iteration: 1\n {2}iterations:\n {4}- n: 1\n {6}hero-pr: https:\/\/github\.com\/o\/hero\/pull\/41$/m, "the PR's URL, on the current iteration's entry");
		assert.match(readFileSync(join(o.main, root), "utf8"), /^ {2}hero-branch: nosedive\/effort\/alpha$/m, "a new effort's hero-branch");
		assert.equal(sh(o.main, "log", "-1", "--format=%s"), "root(alpha): record its hero PR 41", "a mechanical subject: the root alone");
		assert.equal(sh(o.main, "status", "--porcelain"), "", "only that file, committed");
		const n = host.calls.length;
		const shown = await runCommand("pr", {}, env);
		assert.deepEqual([shown.mode, shown.effort, (shown.pr as { id: string; cached: boolean }).id, (shown.pr as { cached: boolean }).cached], ["effort", "alpha", "41", true]);
		assert.equal(host.calls.length, n, "cached: no CLI call");
		await runCommand("pr", { refresh: true }, env);
		assert.equal(host.calls.length, n + 1, "--refresh looks again");
		const upload = await runCommand("pr", { upload: join(o.main, "chat.txt") }, env).catch((e: Error) => e);
		assert.match(String((upload as Error).message), /GitHub has no API to attach a file/);
	} finally {
		t.done();
	}
});

test("katy:pr --ensure describes an effort root too long for the host as a summary linking the full root, never refusing it", async () => {
	const { t, o } = await onAlpha();
	try {
		const root = sh(o.main, "ls-files", "efforts");
		commit(o.main, "feat(alpha): its story", { [root]: `${readFileSync(join(o.main, root), "utf8")}\n${"x".repeat(70_000)}\n` });
		sh(o.main, "push", "-q", "origin", "HEAD:refs/heads/nosedive/effort/alpha");
		const host = fakeHost();
		const env = { cwd: o.main, run: host.run };
		const made = await runCommand("pr", { ensure: true }, env);
		assert.equal((made.pr as { action: string }).action, "created");
		const body = host.prs[0]!.body;
		assert.ok(body.length <= 65486, `${body.length}`);
		assert.ok(!body.includes("xxxx"), "the paragraph too long to fit is left out whole");
		assert.ok(body.includes(`This is a summary, to fit the host's limit: the full effort root is [${root.split("/").pop()}](https://github.com/o/hero/blob/nosedive/effort/alpha/${root})`), body);
	} finally {
		t.done();
	}
});

test("katy:pr --attach records an existing PR from the effort's branch, refusing one from another branch; --list adds the feats' work-branch PRs", async () => {
	const { t, o } = await onAlpha();
	try {
		const host = fakeHost([pr({ id: "12", branch: "nosedive/effort/alpha" }), pr({ id: "13", branch: "elsewhere" }), pr({ id: "3", branch: "work/chat", target: "main" })]);
		const env = { cwd: o.main, run: host.run };
		await assert.rejects(runCommand("pr", { attach: "13" }, env), /PR 13 comes from elsewhere, not alpha's branch nosedive\/effort\/alpha/);
		await assert.rejects(runCommand("pr", { attach: "99" }, env), /no PR 99/);
		const a = await runCommand("pr", { attach: "#12", effort: "alpha" }, env);
		assert.deepEqual([a.effort, a.pr, (a.heroPr as { written: boolean }).written], ["alpha", "12", true]);
		// A dive in flight with a writable scope on a repo whose origin is GitHub.
		const repo = "01a25000-0000-7000-8000-0000000000e1";
		commit(o.main, "plan", {
			[`.nosedive/repos/${repo}.md`]: `---\nkind: repo\nid: ${repo}\nname: sub\nmeta:\n  trunk: main\n  remotes:\n    origin: git@github.com:o/sub.git\n---\n`,
			"kb/01a25000-0000-7000-8000-0000000000d1.md": `---\nkind: dive\nid: 01a25000-0000-7000-8000-0000000000d1\nname: 0000d1.chat\nscopes:\n  - ${repo}:\n      work-branch: work/chat\nmeta:\n  feat: 01a25000-0000-7000-8000-0000000000f1\n---\n`,
			"kb/01a25000-0000-7000-8000-0000000000d2.md": `---\nkind: dive\nid: 01a25000-0000-7000-8000-0000000000d2\nname: 0000d2.old\nscopes:\n  - ${repo}:\n      work-branch: work/old\nmeta:\n  feat: x\n  outcome: landed\n---\n`,
		});
		const l = await runCommand("pr", { list: true }, env);
		const prs = l.prs as { kind: string; id?: string; repo?: string; branch: string; status: string }[];
		assert.deepEqual(prs.map((p) => [p.kind, p.repo ?? null, p.branch, p.status, p.id ?? null]), [["hero", null, "nosedive/effort/alpha", "open", "12"], ["feat", "sub", "work/chat", "open", "3"]], "a landed dive's branch isn't asked about");
	} finally {
		t.done();
	}
});

test("katy:pr in the hero mode has no PR in context; --ensure says hero-mode and changes nothing", async () => {
	const t = team(1, GH);
	try {
		const o = t.machines[0]!;
		const host = fakeHost();
		const r = await runCommand("pr", {}, { cwd: o.main, run: host.run });
		assert.deepEqual([r.mode, r.pr], ["hero", null]);
		const e = await runCommand("pr", { ensure: true }, { cwd: o.main, run: host.run });
		assert.equal((e.pr as { action: string }).action, "hero-mode");
		assert.equal(host.calls.length, 0);
	} finally {
		t.done();
	}
});

test("katy:pr through the real CLI path: a fake gh on PATH answers, and katy reads its JSON", async () => {
	const { t, o } = await onAlpha();
	const saved = process.env.PATH;
	try {
		const fake = fakeGhOnPath(t.root, [pr({ id: "77", branch: "nosedive/effort/alpha", title: "effort alpha" })]);
		process.env.PATH = fake.path;
		const r = await runCommand("pr", { refresh: true }, { cwd: o.main });
		const got = r.pr as { status: string; id: string; provider: string; url: string };
		assert.deepEqual([got.status, got.id, got.provider, got.url], ["open", "77", "gh", "https://github.com/o/hero/pull/77"]);
		const calls = JSON.parse(readFileSync(fake.state, "utf8")).calls as string[][];
		assert.deepEqual(calls[0]!.slice(0, 8), ["pr", "list", "--repo", "o/hero", "--head", "nosedive/effort/alpha", "--base", "main"]);
		writeFileSync(join(o.main, ".nosedive", "local", "config.yaml"), "katy:\n  pr-provider: az\n");
		const az = await runCommand("pr", { refresh: true }, { cwd: o.main });
		assert.match(String((az.pr as { hint: string }).hint), /isn't an Azure DevOps URL az can use/, "the config overrides origin's choice");
	} finally {
		process.env.PATH = saved;
		t.done();
	}
});

test("docUrl opens a file on a branch: GitHub's blob view (Enterprise too), Azure DevOps's file view", () => {
	assert.equal(docUrl({ host: "github", owner: "o", repo: "hero" }, "nosedive/pilot/test-pilot", "kb/a b.md"), "https://github.com/o/hero/blob/nosedive/pilot/test-pilot/kb/a%20b.md");
	assert.equal(docUrl({ host: "github", owner: "o", repo: "hero", hostname: "git.example.test" }, "main", "/kb/x.md"), "https://git.example.test/o/hero/blob/main/kb/x.md");
	assert.equal(docUrl({ host: "ado", org: "example-org", project: "example-project Team", repo: "nosedive" }, "nosedive/effort/x", "kb/x.md"), "https://dev.azure.com/example-org/example-project%20Team/_git/nosedive?path=%2Fkb%2Fx.md&version=GBnosedive%2Feffort%2Fx");
});

test("mmdcRenderer runs mermaid-cli on the source to a PNG, its sandbox kept unless asked, and says why when it can't", async () => {
	const calls: string[][] = [];
	const run: Runner = async (cmd, args) => {
		calls.push([cmd, ...args]);
		writeFileSync(args[args.indexOf("-o") + 1]!.replace(/^"|"$/g, ""), "PNG");
		return { code: 0, stdout: "", stderr: "" };
	};
	const r = await mmdcRenderer({ run, command: "mmdc", platform: "linux" })("graph TD\n  a --> b");
	assert.ok(r.ok && r.bytes.toString() === "PNG");
	assert.equal(calls[0]![0], "mmdc");
	assert.deepEqual(calls[0]!.filter((a) => a.startsWith("-")), ["-q", "-i", "-o", "-b", "-s"], "no puppeteer config: Chromium keeps its sandbox");
	await mmdcRenderer({ run, command: "mmdc", noSandbox: true, platform: "linux" })("x");
	const p = calls[1]![calls[1]!.indexOf("-p") + 1]!;
	assert.ok(p.endsWith("puppeteer.json"), "KATY_MMDC_NO_SANDBOX=1: a config turning it off");
	const failed = await mmdcRenderer({ run: async () => ({ code: 1, stdout: "", stderr: "Error: Parse error on line 2\n" }) })("graph TD\n  a -->");
	assert.deepEqual(failed, { ok: false, hint: "mermaid-cli couldn't draw a diagram: Error: Parse error on line 2" });
	assert.deepEqual(await mmdcRenderer({ run: async () => ({ code: "ENOENT", stdout: "", stderr: "" }) })("x"), { ok: false, hint: MMDC_MISSING });
	assert.deepEqual(await mmdcRenderer({ run: async () => ({ code: 0, stdout: "", stderr: "" }) })("x"), { ok: false, hint: "mermaid-cli drew no image" });
});

test("KATY_MMDC may hold a command with args, split without a shell; on Windows a bare mmdc runs as mmdc.cmd through cmd.exe, quoted", async () => {
	assert.deepEqual(splitCommand(`npx -y -p @mermaid-js/mermaid-cli mmdc`), ["npx", "-y", "-p", "@mermaid-js/mermaid-cli", "mmdc"]);
	assert.deepEqual(splitCommand(`"C:\\Program Files\\mmdc.cmd" --puppeteerConfigFile 'my cfg.json' a"b c"d $(rm) ; x`), ["C:\\Program Files\\mmdc.cmd", "--puppeteerConfigFile", "my cfg.json", "ab cd", "$(rm)", ";", "x"]);
	assert.deepEqual(splitCommand(`C:\\tools\\mmdc.cmd -t dark`), ["C:\\tools\\mmdc.cmd", "-t", "dark"], "a backslash outside quotes is a path's");
	assert.equal(splitCommand(`mmdc "open`), null);
	const calls: string[][] = [];
	const run: Runner = async (cmd, args) => (calls.push([cmd, ...args]), { code: 0, stdout: "", stderr: "" });
	await mmdcRenderer({ run, command: "npx -y -p @mermaid-js/mermaid-cli mmdc", platform: "linux" })("x");
	assert.deepEqual(calls[0]!.slice(0, 6), ["npx", "-y", "-p", "@mermaid-js/mermaid-cli", "mmdc", "-q"], "the command's own args first, as given");
	await mmdcRenderer({ run, command: "mmdc -t dark", platform: "win32" })("x");
	assert.equal(calls[1]![0], "mmdc.cmd");
	assert.ok(calls[1]!.slice(1).every((a) => /^".*"$/.test(a)), "each arg quoted for cmd.exe");
	assert.deepEqual(calls[1]!.slice(1, 4), ['"-t"', '"dark"', '"-q"']);
	await mmdcRenderer({ run, command: `"C:\\Program Files\\nodejs\\mmdc.cmd"`, platform: "win32" })("x");
	assert.equal(calls[2]![0], "C:\\Program Files\\nodejs\\mmdc.cmd", "a named .cmd is kept as it is");
	const unsafe = await mmdcRenderer({ run, command: "mmdc -t %PATH%", platform: "win32" })("x");
	assert.deepEqual(unsafe, { ok: false, hint: "can't run mmdc.cmd safely through cmd.exe: an argument holds a quote, % or !" });
	assert.equal(calls.length, 3, "never run");
	assert.match((await mmdcRenderer({ run, command: `mmdc "x` })("x") as { hint: string }).hint, /KATY_MMDC isn't a command katy can run/);
});

test("katy:pr --attach renames a deprecated meta.branch to hero-branch and records the PR on the current entry; a root on the old hero-pr alone is refused", async () => {
	const { t, o } = await onAlpha();
	try {
		const root = sh(o.main, "ls-files", "efforts");
		const doc = readFileSync(join(o.main, root), "utf8");
		const host = fakeHost([pr({ id: "12", branch: "nosedive/effort/alpha" })]);
		const env = { cwd: o.main, run: host.run };
		// Still on the old hero-pr alone: unread, and not written, with the hand conversion named.
		commit(o.main, "feat(alpha): an older root", { [root]: doc.replace(/\n---\n/, "\n  hero-pr: 12\n---\n") });
		const head = sh(o.main, "rev-parse", "HEAD");
		const refused = await runCommand("pr", { attach: "12" }, env);
		assert.equal((refused.heroPr as { written: boolean }).written, false);
		assert.match((refused.heroPr as { hint: string }).hint, /keeps meta\.hero-pr and no meta\.iterations, so it isn't rewritten: .*convert it by hand first/);
		assert.equal(sh(o.main, "rev-parse", "HEAD"), head, "nothing committed");
		// The deprecated branch alone: renamed, the PR recorded on the current entry.
		commit(o.main, "feat(alpha): its branch the old way", { [root]: doc.replace("  hero-branch:", "  branch:") });
		const before = await runCommand("efforts", {}, env);
		const row = (before.efforts as { name: string; heroPr: number; heroPrUrl: string | null; deprecated: string[] }[]).find((e) => e.name === "alpha")!;
		assert.deepEqual([row.heroPr, row.heroPrUrl, row.deprecated], [null, null, ["branch"]], "branch still read");
		const a = await runCommand("pr", { attach: "12" }, env);
		assert.equal((a.heroPr as { written: boolean }).written, true);
		const now = readFileSync(join(o.main, root), "utf8");
		assert.match(now, /^ {2}hero-branch: nosedive\/effort\/alpha\n {2}current-iteration: 1\n {2}iterations:\n {4}- n: 1\n {6}hero-pr: https:\/\/github\.com\/o\/hero\/pull\/12$/m, "the PR's URL on the current entry");
		assert.doesNotMatch(now, /^ {2}branch:/m);
		const again = await runCommand("pr", { attach: "12" }, env);
		assert.equal((again.heroPr as { written: boolean }).written, false, "nothing left to rewrite");
	} finally {
		t.done();
	}
});
