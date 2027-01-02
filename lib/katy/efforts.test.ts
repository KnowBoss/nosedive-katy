import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runCommand } from "./commands.ts";
import { addRootsLine, assignEfforts, heroPrOf, bookkeepingCommit, legacyLead, withLead, isEstablished, canMove, createEffort, dashEfforts, diverToken, dropRootsLine, effortName, effortOfFeat, findWorkFor, listEfforts, markerFile, matchEfforts, matchWords, modeOf, parseEffort, readEfforts, readMarker, retireEffort, retireEffortInto, rootEntryPath, rootRemoval, rootsOf, setMeta, STAGES, switchEffort, withClosedIteration, typoBudget, typoDistance, watchEffort, writeMarker } from "./efforts.ts";
import { DIVE_BRANCH, trunkOf } from "./gitx.ts";
import { effortDoc } from "./test-crud.ts";
import { commit, EMAIL, sh, team } from "./test-team.ts";
import { findWorkIn, readEfforts as readFindWorkEfforts } from "./find-work.ts";
import { currentEffortName, withHeroPr } from "./team.ts";

// Ported from an earlier bridge cape's tests. Every remote is a temp bare repo.

const legacy = `---\nkind: bridge:effort\nid: 01a2\nname: example-effort\ngist: "g"\nmeta:\n  pilot: other-pilot\n  branch: nosedive/pilot/other-pilot\n  current-iteration: 1\n  iterations:\n    - n: 1\n      hero-pr: https://example.test/o/r/pull/1234\n  find-work:\n    - key: a\n      label: A thing\n      hint: Do it\nlinks:\n  - kb/01a25b7b-0000-7000-8000-0000000000e3.md:\n      rel: goals.feat\n---\n\n# x\n`;

test("parseEffort reads the kind's meta (katy's, and the bridge cape's bridge:effort unchanged), and effortName refuses bad names", () => {
	const e = parseEffort(legacy, "efforts/example-effort/01a2.md")!;
	assert.deepEqual({ name: e.name, lead: e.lead, branch: e.branch, heroPr: e.heroPr, stage: e.stage, findWork: e.findWork, goals: e.goals }, { name: "example-effort", lead: "other-pilot", branch: "nosedive/pilot/other-pilot", heroPr: 1234, stage: "design", findWork: [{ key: "a", label: "A thing", hint: "Do it" }], goals: ["kb/01a25b7b-0000-7000-8000-0000000000e3.md"] });
	for (const kind of ["katy:effort", "effort", "bridge:effort"]) assert.equal(parseEffort(legacy.replace("kind: bridge:effort", `kind: ${kind}`), "p")?.name, "example-effort", kind);
	assert.equal(parseEffort(legacy.replace("kind: bridge:effort", "kind: other:effort"), "p"), null, "another cape's effort kind isn't katy's");
	const doc = (stage: string) => parseEffort(`---\nkind: katy:effort\nid: x\nname: n\nmeta:\n  pilot: p\n  branch: b\n  stage: ${stage}\n---\n`, "p")!.stage;
	assert.deepEqual(["design", "implement", "verify", "evaluate", "bogus"].map(doc), ["design", "implement", "verify", "evaluate", "design"], "a stage, design when unknown");
	assert.equal(parseEffort("---\nkind: memo\nid: x\nname: n\n---\n", "p"), null);
	assert.equal(parseEffort("---\nkind: katy:effort\nid: x\nname: n\nmeta:\n  pilot: p\n---\n", "p"), null, "no branch");
	for (const bad of ["Bad", "state", "main", "-x", "x".repeat(41), "01a25154-0000-7000-8000-0000000000e1", "nosedive-0123456789ab-x"]) assert.ok(effortName(bad), bad);
	assert.equal(effortName("example-effort"), null);
});

test("addRootsLine keeps the effort lines sorted and is idempotent; dropRootsLine takes one out; rootsOf reads block and flow styles", () => {
	const base = "id: h\nroots:\n  - kb/a.md\n  - capes/x.md\n";
	const one = addRootsLine(base, "efforts/b/2.md");
	assert.equal(one, "id: h\nroots:\n  - kb/a.md\n  - capes/x.md\n  - efforts/b/2.md\n");
	const two = addRootsLine(one, "efforts/a/1.md");
	assert.match(two, /- efforts\/a\/1\.md\n {2}- efforts\/b\/2\.md\n$/);
	assert.equal(addRootsLine(two, "efforts/a/1.md"), two);
	assert.equal(addRootsLine("", "efforts/a/1.md"), "roots:\n  - efforts/a/1.md\n");
	assert.equal(dropRootsLine(two, "efforts/a/1.md"), one);
	assert.deepEqual(rootsOf(two), ["kb/a.md", "capes/x.md", "efforts/a/1.md", "efforts/b/2.md"]);
	assert.deepEqual(rootsOf("id: h\nroots: [kb/a.md, 'efforts/b/2.md']\n"), ["kb/a.md", "efforts/b/2.md"]);
});

test("rootsOf reads core's `{ root: <path>, capes: inherit }` entries beside plain ones, in block and flow styles", () => {
	assert.deepEqual(rootsOf("roots:\n  - kb/root.md\n  - { root: efforts/alpha/x.md, capes: inherit }\n  - efforts/beta/y.md\n"), ["kb/root.md", "efforts/alpha/x.md", "efforts/beta/y.md"]);
	assert.deepEqual(rootsOf("roots:\r\n  - {capes: inherit, root: 'efforts/a/1.md'}\r\n  - kb/a.md\r\nid: h\r\n"), ["efforts/a/1.md", "kb/a.md"], "key order, quotes and CRLF");
	assert.deepEqual(rootsOf("id: h\nroots: [kb/a.md, { root: efforts/b/2.md, capes: inherit }, \"efforts/c/3.md\"]\n"), ["kb/a.md", "efforts/b/2.md", "efforts/c/3.md"]);
	assert.deepEqual(rootsOf("roots:\n  - { capes: inherit }\n  - kb/a.md\n"), ["kb/a.md"], "a mapping naming no root is skipped");
	assert.deepEqual([rootEntryPath(" { root: efforts/a/1.md, capes: inherit } "), rootEntryPath("'kb/a.md'"), rootEntryPath("{ capes: inherit }"), rootEntryPath("")], ["efforts/a/1.md", "kb/a.md", null, null]);
	assert.deepEqual(rootsOf("roots:\n  - root: efforts/a/1.md\n    capes: inherit\n  - capes: inherit\n    root: efforts/b/2.md\n  - kb/a.md # the primary\nid: h\n"), ["efforts/a/1.md", "efforts/b/2.md", "kb/a.md"], "block mappings, either key first, and a trailing comment");
});

test("addRootsLine and dropRootsLine edit a flow-style roots: as a block, never adding a second roots: key", () => {
	const flow = "id: h\nroots: [kb/a.md, { root: efforts/a/1.md, capes: inherit }]\n";
	assert.equal(dropRootsLine(flow, "efforts/a/1.md"), "id: h\nroots:\n  - kb/a.md\n");
	assert.equal(dropRootsLine(flow, "efforts/none.md"), flow, "nothing to drop: unchanged");
	assert.equal(dropRootsLine("id: h\nroots: [efforts/a/1.md]\n", "efforts/a/1.md"), "id: h\n");
	assert.equal(addRootsLine(flow, "efforts/a/1.md"), flow, "already listed: unchanged");
	assert.equal(addRootsLine(flow, "efforts/b/2.md", { inherit: true }), "id: h\nroots:\n  - kb/a.md\n  - { root: efforts/a/1.md, capes: inherit }\n  - { root: efforts/b/2.md, capes: inherit }\n");
	assert.equal(addRootsLine("id: h\nroots: []\n", "efforts/a/1.md"), "id: h\nroots:\n  - efforts/a/1.md\n");
	const block = "roots:\n  - kb/a.md\n  - root: efforts/a/1.md\n    capes: inherit\n  - efforts/c/3.md\nid: h\n";
	assert.equal(dropRootsLine(block, "efforts/a/1.md"), "roots:\n  - kb/a.md\n  - efforts/c/3.md\nid: h\n", "a block mapping goes whole");
	assert.equal(addRootsLine(block, "efforts/b/2.md"), "roots:\n  - kb/a.md\n  - root: efforts/a/1.md\n    capes: inherit\n  - efforts/b/2.md\n  - efforts/c/3.md\nid: h\n", "sorted after a block mapping, not inside it");
});

test("addRootsLine writes either form, sorted by path among the efforts/ entries of both forms, and is idempotent across forms", () => {
	const base = "id: h\nroots:\n  - kb/a.md\n  - { root: efforts/b/2.md, capes: inherit }\n";
	const one = addRootsLine(base, "efforts/a/1.md", { inherit: true });
	assert.equal(one, "id: h\nroots:\n  - kb/a.md\n  - { root: efforts/a/1.md, capes: inherit }\n  - { root: efforts/b/2.md, capes: inherit }\n");
	const two = addRootsLine(one, "efforts/c/3.md");
	assert.match(two, /- \{ root: efforts\/b\/2\.md, capes: inherit \}\n {2}- efforts\/c\/3\.md\n$/, "a plain one sorts among inherit ones");
	assert.equal(addRootsLine(addRootsLine("roots:\n  - kb/a.md\n  - efforts/c/3.md\n", "efforts/b/2.md", { inherit: true }), "efforts/a/1.md"), "roots:\n  - kb/a.md\n  - efforts/a/1.md\n  - { root: efforts/b/2.md, capes: inherit }\n  - efforts/c/3.md\n");
	assert.equal(addRootsLine(two, "efforts/a/1.md"), two, "listed inherit, added plain: unchanged");
	assert.equal(addRootsLine(two, "efforts/c/3.md", { inherit: true }), two, "listed plain, added inherit: unchanged");
	assert.equal(addRootsLine("id: h\n", "efforts/a/1.md", { inherit: true }), "id: h\nroots:\n  - { root: efforts/a/1.md, capes: inherit }\n");
	assert.deepEqual(rootsOf(two), ["kb/a.md", "efforts/a/1.md", "efforts/b/2.md", "efforts/c/3.md"]);
});

test("dropRootsLine takes a root out in either form, only from the roots: block, and roots: with its last one", () => {
	const both = "id: h\nroots:\n  - kb/a.md\n  - { root: efforts/a/1.md, capes: inherit }\n  - efforts/b/2.md\nother:\n  - efforts/a/1.md\n";
	assert.equal(dropRootsLine(both, "efforts/a/1.md"), "id: h\nroots:\n  - kb/a.md\n  - efforts/b/2.md\nother:\n  - efforts/a/1.md\n");
	assert.equal(dropRootsLine(both, "efforts/b/2.md"), "id: h\nroots:\n  - kb/a.md\n  - { root: efforts/a/1.md, capes: inherit }\nother:\n  - efforts/a/1.md\n");
	assert.equal(dropRootsLine(both, "efforts/none.md"), both);
	assert.equal(dropRootsLine("id: h\nroots:\n  - {root: efforts/a/1.md, capes: inherit}\n", "efforts/a/1.md"), "id: h\n");
});

test("an effort whose roots line is `capes: inherit` is listed by efforts and find work, and retires cleanly", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const c = await createEffort(o, "alpha");
		sh(o.main, "switch", "-q", "--detach", c.commit);
		const plain = sh(o.main, "show", `${c.commit}:.nosedive/config.yaml`);
		const inherit = commit(o.main, "alpha wears the hero's capes", { ".nosedive/config.yaml": addRootsLine(dropRootsLine(plain, c.path), c.path, { inherit: true }) });
		assert.match(sh(o.main, "show", `${inherit}:.nosedive/config.yaml`), /\n {2}- \{ root: efforts\/alpha\/[0-9a-f-]+\.md, capes: inherit \}$/);
		sh(o.main, "push", "-q", "-f", "origin", `${inherit}:refs/heads/nosedive/effort/alpha`, `${inherit}:refs/heads/main`);
		sh(o.main, "switch", "-q", "-C", "alpha", inherit);
		sh(o.main, "fetch", "-q", "origin");
		assert.deepEqual((await listEfforts(o)).efforts.map((e) => e.name), ["alpha"]);
		assert.deepEqual(readFindWorkEfforts({ dir: o.main }).map((e) => e.name), ["alpha"]);
		const r = await retireEffort(o, "alpha", { merged: true, pr: "7" });
		assert.doesNotMatch(sh(o.main, "show", `${r.commit}:.nosedive/config.yaml`), /efforts\//, "the inherit line goes");
		assert.equal(sh(o.main, "ls-tree", "-r", "--name-only", r.commit!).includes("efforts/"), false);
	} finally {
		t.done();
	}
});

test("setMeta sets, adds and removes one meta key, leaving the rest", () => {
	const t = setMeta(legacy, "hero-pr", "7");
	assert.match(t, /^ {2}hero-pr: 7$/m);
	assert.ok(t.includes("    - key: a\n      label: A thing"));
	const added = setMeta("---\nkind: katy:effort\nid: x\nname: n\nmeta:\n  pilot: p\n  branch: b\n  find-work:\n    - key: k\n      label: L\n      hint: H\nlinks:\n  - kb/g.md:\n      rel: goals.feat\n---\n\n# N\n", "hero-pr", "9");
	assert.match(added, /find-work:\n {4}- key: k\n {6}label: L\n {6}hint: H\n {2}hero-pr: 9\nlinks:/);
	assert.doesNotMatch(setMeta(t, "hero-pr", null), /^ {2}hero-pr/m);
	assert.match(setMeta("---\nkind: katy:effort\nid: x\n---\n", "pilot", "q"), /^meta:\n {2}pilot: q$/m);
});

test("a switch refuses, naming why: dirty, mid-rebase, on a dive branch", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		assert.equal(await canMove(o.main), null);
		writeFileSync(join(o.main, "kb", "x.md"), "dirty\n");
		sh(o.main, "add", "kb/x.md");
		assert.match((await canMove(o.main))!, /uncommitted changes/);
		sh(o.main, "commit", "-qm", "x");
		writeFileSync(join(o.main, "untracked.txt"), "fine\n");
		assert.equal(await canMove(o.main), null, "untracked files don't block");
		const gitDir = sh(o.main, "rev-parse", "--path-format=absolute", "--git-dir");
		mkdirSync(join(gitDir, "rebase-merge"));
		assert.match((await canMove(o.main))!, /a rebase in progress/);
		rmSync(join(gitDir, "rebase-merge"), { recursive: true });
		const dive = `nosedive-${diverToken(sh(o.main, "rev-parse", "--show-toplevel"), "main", EMAIL)}-01a2519b-0000-7000-8000-0000000000e2`;
		assert.match(dive, DIVE_BRANCH);
		sh(o.main, "switch", "-q", "-c", dive);
		assert.match((await canMove(o.main))!, /on the dive branch/);
	} finally {
		t.done();
	}
});

test("--new makes the root, its roots line and the branch; takes --branch, --pilot and --from; refuses bad names, the trunk and duplicates", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const c = await createEffort(o, "alpha");
		assert.equal(c.branch, "nosedive/effort/alpha");
		assert.ok(c.pushed);
		assert.equal(sh(o.main, "ls-remote", t.remote, "refs/heads/nosedive/effort/alpha").split(/\s/)[0], c.commit);
		assert.match(sh(o.main, "show", `${c.commit}:.nosedive/config.yaml`), /roots:\n {2}- kb\/[0-9a-f-]+\.md\n {2}- efforts\/alpha\/[0-9a-f-]+\.md/);
		assert.match(sh(o.main, "show", `${c.commit}:${c.path}`), /^---\nkind: effort\n[^]*\n      canonical: true\n/, "minted canonical");
		const e = (await listEfforts(o)).efforts;
		assert.deepEqual(e.map((x) => [x.name, x.lead, x.pilot, x.branch, x.local, x.heroPr]), [["alpha", o.pilot, o.pilot, "nosedive/effort/alpha", "alpha", null]], "a row has its lead, and pilot, the same, for apps reading the older field");
		assert.equal(sh(o.main, "rev-parse", "alpha@{upstream}"), c.commit);
		assert.equal(sh(o.main, "ls-remote", t.remote, "refs/heads/main").split(/\s/)[0], sh(o.main, "rev-parse", "origin/main"), "the trunk is untouched");
		await assert.rejects(createEffort(o, "alpha"), /already an effort named alpha/);
		await assert.rejects(createEffort(o, "Bad Name"), /isn't an effort name/);
		await assert.rejects(createEffort(o, "beta", { branch: "main" }), /is the trunk/);
		await assert.rejects(createEffort(o, "beta", { branch: "nosedive/effort/alpha" }), /already has the branch/);
		// Any branch: an existing origin branch is built on and not pushed.
		sh(o.main, "push", "-q", t.remote, "origin/main:refs/heads/nosedive/pilot/test-pilot");
		const b = await createEffort(o, "beta", { branch: "nosedive/pilot/test-pilot" });
		assert.equal(b.pushed, false);
		assert.equal(sh(o.main, "rev-parse", "beta@{upstream}"), sh(o.main, "rev-parse", "origin/nosedive/pilot/test-pilot"));
		assert.notEqual(sh(o.main, "rev-parse", "beta"), sh(o.main, "rev-parse", "origin/nosedive/pilot/test-pilot"), "the root is a local commit on it");
		// --from another effort's tip, --pilot another pilot.
		const g = await createEffort(o, "gamma", { from: "alpha", pilot: "someone-else" });
		assert.equal(g.base, c.commit, "gamma starts at alpha's tip");
		assert.deepEqual([g.lead, g.pilot], ["someone-else", "someone-else"], "the lead, and the older field the same");
		await assert.rejects(createEffort(o, "delta", { from: "nope" }), /no effort named nope/);
	} finally {
		t.done();
	}
});

test("the picker lists effort roots and main only: a root of another kind, or a bare nosedive/effort branch with no root, is no effort; a root lives anywhere", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		// A bare effort-looking branch with no root on it: never a row: no effort (main), or a root pointing to an effort
		// kind.
		sh(o.main, "push", "-q", t.remote, "main:refs/heads/nosedive/effort/ghost");
		// A root that isn't an effort, and an effort root outside efforts/.
		commit(o.main, "roots", {
			"kb/memo-root.md": "---\nkind: memo\nid: 01a25000-0000-7000-8000-00000000aaaa\nname: not-an-effort\n---\n",
			"teams/omega/01a25000-0000-7000-8000-00000000bbbb.md": "---\nkind: katy:effort\nid: 01a25000-0000-7000-8000-00000000bbbb\nname: omega\ngist: \"o\"\nmeta:\n  pilot: test-pilot\n  branch: nosedive/effort/omega\n---\n",
			".nosedive/config.yaml": `${readFileSync(join(o.main, ".nosedive", "config.yaml"), "utf8")}  - kb/memo-root.md\n  - teams/omega/01a25000-0000-7000-8000-00000000bbbb.md\n`,
		});
		sh(o.main, "fetch", "-q", "origin");
		const rows = (await listEfforts(o)).efforts;
		assert.deepEqual(rows.map((r) => r.name), ["omega"]);
		const j = await runCommand("efforts", {}, { cwd: o.main });
		assert.deepEqual((j.efforts as { name: string }[]).map((r) => r.name), ["omega"]);
		assert.equal(j.mode, "hero");
		assert.match(String(j.markdown), /\*\*hero\*\* \(current\)/);
		assert.doesNotMatch(String(j.markdown), /ghost|not-an-effort/);
	} finally {
		t.done();
	}
});

test("the current effort follows the branch; main mode has no effort; a switch records the marker the rpc's effort event reads", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		await createEffort(o, "gamma");
		assert.equal((await modeOf(o)).mode, "hero", "on the trunk: main mode");
		const seen: { effort: string | null; via: string }[] = [];
		const stop = watchEffort(o.main, (e) => seen.push(e), 50);
		await new Promise((r) => setTimeout(r, 120));
		const a = await switchEffort(o, "alpha");
		assert.deepEqual([a.from, a.to, a.branch, a.switched], [null, "alpha", "alpha", true]);
		assert.equal(sh(o.main, "branch", "--show-current"), "alpha");
		const m = await modeOf(o);
		assert.equal(m.mode === "effort" && m.effort.name, "alpha");
		assert.equal(readMarker(o.main)?.effort, "alpha");
		await new Promise((r) => setTimeout(r, 200));
		stop();
		assert.ok(seen.some((e) => e.effort === "alpha" && e.via === "katy"), JSON.stringify(seen));
		const g = await switchEffort(o, "gamma");
		assert.equal(g.from, "alpha");
		const main = await switchEffort(o, "main");
		assert.deepEqual([main.from, main.to, main.branch], ["gamma", null, "main"]);
		assert.equal((await modeOf(o)).mode, "hero");
		assert.equal(readMarker(o.main)?.effort, null);
		await assert.rejects(switchEffort(o, "nope"), /no effort named nope/);
		writeFileSync(join(o.main, "kb", "x.md"), "dirty\n");
		sh(o.main, "add", "kb/x.md");
		await assert.rejects(switchEffort(o, "alpha"), /uncommitted changes/);
		assert.equal(sh(o.main, "branch", "--show-current"), "main", "a refused switch moves nothing");
		assert.ok(markerFile(o.main).endsWith(join(".nosedive", "local", "katy", "effort.json")));
	} finally {
		t.done();
	}
});

test("a switch refuses a local branch of the effort's name that records elsewhere with commits it would strand, and repoints one behind", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const c = await createEffort(o, "alpha");
		sh(o.main, "branch", "-D", "alpha");
		sh(o.main, "branch", "--track", "alpha", "origin/main");
		sh(o.main, "switch", "-q", "alpha");
		commit(o.main, "local work");
		sh(o.main, "switch", "-q", "main");
		await assert.rejects(switchEffort(o, "alpha"), /records to main and holds 1 commit it lacks/);
		sh(o.main, "branch", "-f", "alpha", "origin/main");
		const s = await switchEffort(o, "alpha");
		assert.equal(s.branch, "alpha");
		assert.equal(sh(o.main, "rev-parse", "HEAD"), c.commit);
		assert.equal(sh(o.main, "rev-parse", "--abbrev-ref", "alpha@{upstream}"), "origin/nosedive/effort/alpha");
	} finally {
		t.done();
	}
});

test("an effort whose branch is under nosedive/katy/effort is found on a machine with no local branch for it", async () => {
	const t = team(2);
	try {
		const [a, b] = t.machines as [(typeof t.machines)[0], (typeof t.machines)[0]];
		await createEffort(a, "alpha", { branch: "nosedive/katy/effort/alpha" });
		await createEffort(a, "beta");
		sh(b.main, "fetch", "-q", "origin");
		assert.deepEqual((await listEfforts(b)).efforts.map((e) => [e.name, e.branch, e.local]), [["alpha", "nosedive/katy/effort/alpha", null], ["beta", "nosedive/effort/beta", null]]);
		assert.equal((await switchEffort(b, "alpha")).branch, "alpha");
		assert.equal(sh(b.main, "rev-parse", "--abbrev-ref", "alpha@{upstream}"), "origin/nosedive/katy/effort/alpha");
	} finally {
		t.done();
	}
});

test("an effort of another pilot is switched to as its helper, writing nothing; a branch only origin has gets a local branch", async () => {
	const t = team(2);
	try {
		const [a, b] = t.machines as [(typeof t.machines)[0], (typeof t.machines)[0]];
		await createEffort(a, "alpha");
		sh(a.main, "switch", "-q", "alpha");
		const root = sh(a.main, "ls-files", "efforts").split("\n")[0]!;
		writeFileSync(join(a.main, root), readFileSync(join(a.main, root), "utf8").replace(`lead: ${a.pilot}`, "lead: someone-else"));
		sh(a.main, "commit", "-qam", "handover");
		sh(a.main, "push", "-q", t.remote, "alpha:refs/heads/main");
		sh(b.main, "pull", "-q");
		assert.equal((await listEfforts(b)).efforts[0]!.mine, false);
		// b helps on someone-else's alpha: the switch goes through, the checkout is in alpha, and nothing is written.
		const helped = await switchEffort(b, "alpha");
		assert.deepEqual([helped.to, helped.branch, helped.switched, helped.helper], ["alpha", "alpha", true, true]);
		assert.equal(readMarker(b.main)?.effort, "alpha");
		assert.equal(sh(b.main, "rev-parse", "HEAD"), sh(b.main, "rev-parse", "origin/nosedive/effort/alpha"), "no commit: the effort's root (its pilot) is as origin has it");
		assert.equal(sh(b.main, "status", "--porcelain", "--untracked-files=no"), "");
		await switchEffort(b, "main");
		assert.equal((await listEfforts(b)).efforts[0]!.lead, "someone-else", "alpha is still someone-else's");
		// Back to b's pilot: b has no local branch, only origin's; the switch makes one recording to it.
		await createEffort(a, "beta");
		sh(b.main, "fetch", "-q", "origin");
		const s = await switchEffort(b, "beta");
		assert.equal(s.branch, "beta");
		assert.equal(s.helper, false, "b's own effort");
		assert.equal(sh(b.main, "rev-parse", "--abbrev-ref", "beta@{upstream}"), "origin/nosedive/effort/beta");
	} finally {
		t.done();
	}
});

test("on the trunk, another pilot's effort that records to the trunk never makes it current: a switch to main is main mode", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const doc = (name: string, pilot: string) => `---\nkind: katy:effort\nid: ${name}-id\nname: ${name}\ngist: "g"\nmeta:\n  pilot: ${pilot}\n  branch: main\n---\n\n# ${name}\n`;
		const config = readFileSync(join(o.main, ".nosedive", "config.yaml"), "utf8");
		commit(o.main, "an effort another pilot works on the trunk", { "efforts/their-spike/1.md": doc("their-spike", "other-pilot"), ".nosedive/config.yaml": addRootsLine(config, "efforts/their-spike/1.md") });
		const mode = await modeOf(o);
		assert.equal(mode.mode, "hero", JSON.stringify(mode));
		const listed = await listEfforts(o);
		assert.equal(listed.mode.mode, "hero");
		assert.deepEqual(listed.efforts.filter((e) => e.current).map((e) => e.name), [], "no effort is current");
		// Find work and a new thread's effort read it the same way: main mode (tidy only), no effort, for this pilot.
		const cats = await runCommand("find-work-categories", {}, { cwd: o.main, env: { ...process.env, NOSEDIVE_HERO: o.main } });
		assert.deepEqual([cats.mode, cats.effort, (cats.categories as { key: string }[]).map((c) => c.key)], ["hero", null, ["tidy"]], JSON.stringify(cats));
		assert.equal(findWorkIn({ dir: o.main }, undefined, "other-pilot")?.effort, "their-spike", "its own pilot's find work is the effort's");
		assert.equal(await currentEffortName(o.main, o.pilot), null);
		assert.equal(await currentEffortName(o.main, "other-pilot"), "their-spike", "with no marker, its own pilot is in it");
		const sw = await switchEffort(o, "main");
		assert.equal(sw.branch, "main");
		assert.equal((await modeOf(o)).mode, "hero", "after a switch to main, still main mode");
		// The pilot whose effort it is works it on the trunk: for them it is current.
		const theirs = await modeOf({ ...o, pilot: "other-pilot" });
		assert.equal(theirs.mode === "effort" && theirs.effort.name, "their-spike");
	} finally {
		t.done();
	}
});

test("a helper on another pilot's effort that records to the trunk: the switch makes it current for them (modeOf, efforts, find work, the thread's effort), its pilot unchanged; a switch to the hero leaves it", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const doc = (name: string, pilot: string) => `---\nkind: katy:effort\nid: ${name}-id\nname: ${name}\ngist: "g"\nmeta:\n  pilot: ${pilot}\n  branch: main\n---\n\n# ${name}\n`;
		const config = readFileSync(join(o.main, ".nosedive", "config.yaml"), "utf8");
		// pilot-b's shaping and this pilot's own spike both record to the trunk.
		commit(o.main, "two efforts worked on the trunk", {
			"efforts/shaping/1.md": doc("shaping", "pilot-b"),
			"efforts/own-spike/1.md": doc("own-spike", o.pilot),
			".nosedive/config.yaml": addRootsLine(addRootsLine(config, "efforts/shaping/1.md"), "efforts/own-spike/1.md"),
		});
		sh(o.main, "push", "-q", "origin", "main");
		const head = sh(o.main, "rev-parse", "HEAD");
		const before = (await modeOf(o));
		assert.equal(before.mode === "effort" && before.effort.name, "own-spike", "with no marker, this pilot's own trunk effort");
		const s = await switchEffort(o, "shaping");
		assert.deepEqual([s.to, s.branch, s.helper], ["shaping", "shaping", true], "a branch named for the effort, made from origin's trunk");
		assert.equal(sh(o.main, "rev-parse", "--abbrev-ref", "shaping@{upstream}"), "origin/main", "it tracks the trunk");
		const m = await modeOf(o);
		assert.equal(m.mode === "effort" && m.effort.name, "shaping", "the helper is in shaping: the marker's effort wins over their own");
		assert.deepEqual((await listEfforts(o)).efforts.filter((e) => e.current).map((e) => e.name), ["shaping"]);
		const env = { ...process.env, NOSEDIVE_HERO: o.main };
		const cats = await runCommand("find-work-categories", {}, { cwd: o.main, env });
		assert.deepEqual([cats.mode, cats.effort], ["effort", "shaping"], JSON.stringify(cats));
		assert.equal(findWorkIn({ dir: o.main }, undefined, o.pilot)?.effort, "shaping");
		assert.equal(await currentEffortName(o.main, o.pilot), "shaping");
		// Nothing written: shaping stays pilot-b's.
		assert.equal(sh(o.main, "rev-parse", "HEAD"), head);
		assert.equal(sh(o.main, "status", "--porcelain", "--untracked-files=no"), "");
		assert.equal((await readEfforts(o)).find((e) => e.name === "shaping")!.lead, "pilot-b");
		assert.deepEqual([readMarker(o.main)?.id, readMarker(o.main)?.pilot, readMarker(o.main)?.helper], ["shaping-id", o.pilot, true], "the marker records the effort's id and who switched, as a helper");
		// Another pilot on this shared checkout never inherits the helper's effort.
		assert.equal((await modeOf({ ...o, pilot: "pilot-c" })).mode, "hero", "pilot-c, with no trunk effort of their own, is in the hero mode");
		assert.equal(findWorkIn({ dir: o.main }, undefined, "pilot-c")?.mode, "hero");
		assert.equal(await currentEffortName(o.main, "pilot-c"), null);
		// A switch to the hero clears it: back to their own.
		await switchEffort(o, "main");
		const back = await modeOf(o);
		assert.equal(back.mode === "effort" && back.effort.name, "own-spike", "back to the trunk with no effort marked: their own again");
		assert.equal((await modeOf({ ...o, pilot: "pilot-c" })).mode, "hero");
	} finally {
		t.done();
	}
});

test("an effort worked on the trunk lands on current trunk, on a branch named for it: never an unrelated branch that tracks the trunk; one behind is fast-forwarded; a diverged one is left untouched for a fresh one", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const doc = `---\nkind: katy:effort\nid: shaping-id\nname: shaping\ngist: "g"\nmeta:\n  pilot: pilot-b\n  branch: main\n---\n\n# shaping\n`;
		const config = readFileSync(join(o.main, ".nosedive", "config.yaml"), "utf8");
		commit(o.main, "pilot-b's shaping, worked on the trunk", { "efforts/shaping/1.md": doc, ".nosedive/config.yaml": addRootsLine(config, "efforts/shaping/1.md") });
		sh(o.main, "push", "-q", "origin", "main");
		const base = sh(o.main, "rev-parse", "HEAD");
		// An unrelated old branch that tracks main, with commits of its own, and far behind once the trunk moves on.
		sh(o.main, "switch", "-q", "-c", "old-stuff", "--track", "origin/main");
		sh(o.main, "reset", "-q", "--hard", `${base}~1`);
		commit(o.main, "old work 1");
		commit(o.main, "old work 2");
		const oldTip = sh(o.main, "rev-parse", "HEAD");
		sh(o.main, "switch", "-q", "main");
		for (const n of [1, 2, 3]) commit(o.main, `trunk moves on ${n}`);
		sh(o.main, "push", "-q", "origin", "main");
		const trunkTip = sh(o.main, "rev-parse", "origin/main");
		const listed = async () => (await listEfforts(o)).efforts.find((e) => e.name === "shaping")!.local;
		assert.equal(await listed(), null, "the listing's local is never a branch that merely tracks the trunk");
		// No branch named for it: one is made from origin's trunk.
		const first = await switchEffort(o, "shaping");
		assert.deepEqual([first.branch, sh(o.main, "rev-parse", "HEAD"), first.left], ["shaping", trunkTip, undefined]);
		assert.equal(sh(o.main, "rev-parse", "old-stuff"), oldTip, "the unrelated branch is untouched");
		assert.equal(await listed(), "shaping");
		// Behind the trunk: fast-forwarded on the next switch.
		await switchEffort(o, "main");
		commit(o.main, "trunk moves on 4");
		sh(o.main, "push", "-q", "origin", "main");
		const second = await switchEffort(o, "shaping");
		assert.deepEqual([second.branch, sh(o.main, "rev-parse", "HEAD"), second.forwarded], ["shaping", sh(o.main, "rev-parse", "origin/main"), 1]);
		// Diverged (work of its own, and the trunk moved on): left untouched; a fresh shaping-2 is made from the trunk.
		commit(o.main, "helper's own work");
		const diverged = sh(o.main, "rev-parse", "HEAD");
		await switchEffort(o, "main");
		commit(o.main, "trunk moves on 5");
		sh(o.main, "push", "-q", "origin", "main");
		const third = await switchEffort(o, "shaping");
		assert.deepEqual([third.branch, sh(o.main, "rev-parse", "HEAD")], ["shaping-2", sh(o.main, "rev-parse", "origin/main")]);
		assert.deepEqual(third.left, [{ branch: "shaping", ahead: 1, behind: 1 }]);
		assert.equal(sh(o.main, "rev-parse", "shaping"), diverged, "the diverged branch is left as it was");
		assert.equal(await listed(), "shaping-2");
		const m = await modeOf(o);
		assert.equal(m.mode === "effort" && m.effort.name, "shaping", "the helper is in shaping on shaping-2");
	} finally {
		t.done();
	}
});

test("a stale marker never overrides the pilot's own trunk effort: one from an own switch (handed over since), an older katy's, or one naming an effort gone or replaced", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const doc = (name: string, pilot: string, id = `${name}-id`) => `---\nkind: katy:effort\nid: ${id}\nname: ${name}\ngist: "g"\nmeta:\n  pilot: ${pilot}\n  branch: main\n---\n\n# ${name}\n`;
		const config = readFileSync(join(o.main, ".nosedive", "config.yaml"), "utf8");
		commit(o.main, "two efforts worked on the trunk", {
			"efforts/old-a/1.md": doc("old-a", "pilot-b"),
			"efforts/own-b/1.md": doc("own-b", o.pilot),
			".nosedive/config.yaml": addRootsLine(addRootsLine(config, "efforts/old-a/1.md"), "efforts/own-b/1.md"),
		});
		const own = async () => { const m = await modeOf(o); return m.mode === "effort" ? m.effort.name : m.mode; };
		const fw = () => findWorkIn({ dir: o.main }, undefined, o.pilot)?.effort;
		// The pilot switched to old-a while it was their own; it was handed to pilot-b since: no helper marker.
		writeMarker(o.main, "old-a", "main", { id: "old-a-id", pilot: o.pilot, helper: false });
		assert.deepEqual([await own(), fw(), await currentEffortName(o.main, o.pilot)], ["own-b", "own-b", "own-b"]);
		// An older katy's marker (no id, no pilot).
		writeMarker(o.main, "old-a", "main");
		assert.deepEqual([await own(), fw(), await currentEffortName(o.main, o.pilot)], ["own-b", "own-b", "own-b"]);
		// A helper's marker naming an id that is no longer old-a's (retired and remade by that name).
		writeMarker(o.main, "old-a", "main", { id: "someone-elses-id", pilot: o.pilot, helper: true });
		assert.deepEqual([await own(), fw(), await currentEffortName(o.main, o.pilot)], ["own-b", "own-b", "own-b"]);
		// A helper's marker naming an effort that no longer exists.
		writeMarker(o.main, "gone", "main", { id: "gone-id", pilot: o.pilot, helper: true });
		assert.deepEqual([await own(), fw(), await currentEffortName(o.main, o.pilot)], ["own-b", "own-b", "own-b"]);
		// The same helper marker, valid: it wins.
		writeMarker(o.main, "old-a", "main", { id: "old-a-id", pilot: o.pilot, helper: true });
		assert.deepEqual([await own(), fw(), await currentEffortName(o.main, o.pilot)], ["old-a", "old-a", "old-a"]);
	} finally {
		t.done();
	}
});

test("findWorkFor: an effort's own list, its stage's defaults without one, tidy only in main mode", () => {
	const e = (findWork: { key: string; label: string; hint: string }[], stage: (typeof STAGES)[number] = "design") => ({ name: "x", id: "i", path: "p", kind: "katy:effort", gist: "g", lead: "p", branch: "b", heroPr: 5, heroPrUrl: null, lastPr: null, currentIteration: null, iterations: [], legacyIterations: [], deprecated: [], stage, findWork, goals: [], form: { form: "literal" as const, kind: "katy:effort" } });
	const own = [{ key: "a", label: "A", hint: "h" }];
	assert.deepEqual(findWorkFor({ mode: "effort", effort: e(own, "verify"), branch: "b" }), { effort: "x", heroPr: 5, heroPrUrl: null, stage: "verify", mode: "effort", categories: own }, "an own list wins over the stage's");
	const keys = (stage: (typeof STAGES)[number]) => findWorkFor({ mode: "effort", effort: e([], stage), branch: "b" }).categories.map((c) => c.key);
	assert.deepEqual(keys("design"), ["shape", "tidy", "pick"]);
	assert.deepEqual(keys("implement"), ["finish", "bugs", "tests", "tidy", "pick"]);
	assert.deepEqual(keys("verify"), ["live-checks", "review", "gates", "pick"]);
	assert.deepEqual(keys("evaluate"), ["friction", "defects", "tidy", "pick"]);
	for (const s of STAGES) for (const c of findWorkFor({ mode: "effort", effort: e([], s), branch: "b" }).categories) assert.ok(/^[a-z][a-z0-9-]*$/.test(c.key) && c.label && c.hint, `${s}: ${c.key}`);
	assert.deepEqual(findWorkFor({ mode: "hero", branch: "main" }).categories.map((c) => c.key), ["tidy"]);
	assert.equal(findWorkFor({ mode: "none", branch: "x" }).categories.length, 6);
});

test("--assign applies a dash's meta.efforts: one commit per effort whose lead differs, writing meta.lead, on its branch, and the plain push for a subagent to run with the pilot's word", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		await createEffort(o, "beta");
		commit(o.main, "dash", { "kb/dash.md": "---\nkind: memo\nid: 01a25000-0000-7000-8000-00000000da5h\nname: dash-week-50\nmeta:\n  efforts:\n    alpha: someone-else\n    beta: test-pilot\n    nope: x\n---\n" });
		assert.deepEqual([...dashEfforts(readFileSync(join(o.main, "kb", "dash.md"), "utf8"))], [["alpha", "someone-else"], ["beta", "test-pilot"], ["nope", "x"]]);
		const before = sh(o.main, "ls-remote", t.remote, "refs/heads/nosedive/effort/alpha").split(/\s/)[0];
		const dry = await assignEfforts(o, "dash-week-50", true);
		assert.deepEqual(dry.assigned.map((a) => [a.effort, a.from, a.to, a.commit]), [["alpha", "test-pilot", "someone-else", null], ["nope", "", "x", null]]);
		const r = await assignEfforts(o, "kb/dash.md");
		const a = r.assigned[0]!;
		assert.match(a.command!, new RegExp(`^git -C \\S+ push origin ${a.commit}:refs/heads/nosedive/effort/alpha$`));
		assert.equal(sh(o.main, "ls-remote", t.remote, "refs/heads/nosedive/effort/alpha").split(/\s/)[0], before, "nothing pushed");
		const path = (await readEfforts(o)).find((e) => e.name === "alpha")!.path;
		const handed = sh(o.main, "show", `${a.commit}:${path}`);
		assert.match(handed, /^ {2}lead: someone-else$/m, "a handover writes meta.lead");
		assert.doesNotMatch(handed, /^ {2}pilot:/m, "and never meta.pilot");
		assert.deepEqual(sh(o.main, "diff", "--name-only", `${a.commit}^`, a.commit!), path, "only the root changes");
		await assert.rejects(assignEfforts(o, "kb/none.md"), /no doc/);
	} finally {
		t.done();
	}
});

test("--retire needs a merged PR and the root on the trunk; it builds the retire commit and its push to a branch of its own, pushing nothing and never the trunk", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const c = await createEffort(o, "alpha");
		await assert.rejects(retireEffort(o, "alpha", { merged: false, pr: null }), /hasn't merged/);
		await assert.rejects(retireEffort(o, "alpha", { merged: true, pr: "7" }), /doesn't hold alpha's root yet/);
		sh(o.main, "push", "-q", t.remote, `${c.commit}:refs/heads/main`);
		const before = sh(o.main, "ls-remote", t.remote, "refs/heads/main").split(/\s/)[0];
		const r = await retireEffort(o, "alpha", { merged: true, pr: "7" });
		assert.equal(sh(o.main, "ls-tree", "-r", "--name-only", r.commit!).includes("efforts/"), false, "its directory goes");
		assert.doesNotMatch(sh(o.main, "show", `${r.commit}:.nosedive/config.yaml`), /efforts\//, "and its roots line");
		assert.equal(sh(o.main, "log", "-1", "--format=%s", r.commit!), "root(alpha): retire the alpha effort, its PR merged");
		assert.deepEqual([r.via, r.pushed], ["nosedive/katy/retire/alpha", false]);
		assert.deepEqual(r.commands.map((x) => x.replace(/^git -C \S+ /, "")), [`push origin ${r.commit}:refs/heads/nosedive/katy/retire/alpha`]);
		assert.match(r.then, /^Run the push \(a branch of its own, never main\), then katy:effort --retire alpha again: it opens the PR from nosedive\/katy\/retire\/alpha into main/);
		assert.equal(sh(o.main, "ls-remote", t.remote, "refs/heads/main").split(/\s/)[0], before, "nothing pushed");
		const dry = await retireEffort(o, "alpha", { merged: true, pr: "7" }, true);
		assert.deepEqual([dry.commit, dry.pushed, dry.commands], [null, false, []]);
		// Once pushed, a second run finds the commit there: the deletes come, the trunk still untouched.
		sh(o.main, "push", "-q", "origin", `${r.commit}:refs/heads/${r.via}`);
		const again = await retireEffort(o, "alpha", { merged: true, pr: "7" });
		assert.deepEqual([again.commit, again.pushed], [r.commit, true]);
		assert.deepEqual(again.commands.map((x) => x.replace(/^git -C \S+ /, "")), ["push origin --delete nosedive/effort/alpha", "branch -D alpha"]);
		assert.equal(sh(o.main, "ls-remote", t.remote, "refs/heads/main").split(/\s/)[0], before, "the trunk is never pushed");
		// A branch by that name off the trunk, still holding the root, isn't a retire commit: refused, named.
		const off = sh(o.main, "commit-tree", "-p", before, "-m", "not a retire", sh(o.main, "rev-parse", `${before}^{tree}`));
		sh(o.main, "push", "-q", "-f", "origin", `${off}:refs/heads/${r.via}`);
		await assert.rejects(retireEffort(o, "alpha", { merged: true, pr: "7" }), /nosedive\/katy\/retire\/alpha on origin isn't alpha's retire commit \(a stale branch, or one still holding its root\): delete it/);
		// A stale branch by that name the trunk already holds (an earlier effort's): a new retire commit is built on the
		// trunk's tip, and its plain push fast-forwards that branch.
		sh(o.main, "push", "-q", "-f", "origin", `${before}:refs/heads/${r.via}`);
		const stale = await retireEffort(o, "alpha", { merged: true, pr: "7" });
		assert.deepEqual([stale.pushed, sh(o.main, "rev-parse", `${stale.commit}^`)], [false, before]);
		sh(o.main, "push", "-q", "origin", `${stale.commit}:refs/heads/${r.via}`);
		// Its PR merges (rebase and fast-forward): a rerun says it landed, opens nothing, and deletes the retire branch too.
		sh(t.remote, "update-ref", "refs/heads/main", stale.commit!, before);
		const done = await retireEffort(o, "alpha", { merged: true, pr: "7" });
		assert.deepEqual([done.landed, done.pushed], [true, true]);
		assert.match(done.then, /^main already retired alpha: its root is gone from it, so there is no PR to open/);
		assert.deepEqual(done.commands.map((x) => x.replace(/^git -C \S+ /, "")), ["push origin --delete nosedive/katy/retire/alpha", "push origin --delete nosedive/effort/alpha", "branch -D alpha"]);
		// The retire branch deleted after its merge: the trunk retired it already, not "bring the merge in".
		sh(t.remote, "update-ref", "-d", `refs/heads/${r.via}`);
		const gone = await retireEffort(o, "alpha", { merged: true, pr: "7" });
		assert.deepEqual([gone.landed, gone.commands.map((x) => x.replace(/^git -C \S+ /, ""))], [true, ["push origin --delete nosedive/effort/alpha", "branch -D alpha"]]);
		// The name reused: a new alpha, its PR not merged (the provider still finds the old one merged). The old retire on
		// the trunk was another effort's: nothing landed for this one, and no delete of its unmerged branch.
		sh(t.remote, "update-ref", "-d", "refs/heads/nosedive/effort/alpha");
		sh(o.main, "branch", "-D", "alpha");
		sh(o.main, "fetch", "-q", "--prune", "origin");
		const reborn = await createEffort(o, "alpha");
		// Even with the old retire branch still up (in the trunk) and the old effort's root path deleted there.
		sh(o.main, "push", "-q", "origin", `${stale.commit}:refs/heads/${r.via}`);
		await assert.rejects(retireEffort(o, "alpha", { merged: true, pr: "7" }), /doesn't hold alpha's root yet/);
		// The new alpha merged; the old effort's retire branch left behind is not in the trunk (its PR merged by rebase, so
		// the trunk holds a copy, not it). It is no retire commit of this alpha: refused, its delete named, no PR of it.
		sh(o.main, "push", "-q", "origin", `${sh(o.main, "commit-tree", "-p", sh(t.remote, "rev-parse", "main"), "-m", "root(hero): the new alpha merged", sh(o.main, "rev-parse", `${reborn.commit}^{tree}`))}:refs/heads/main`);
		const oldCopy = sh(o.main, "commit-tree", "-p", `${stale.commit}^`, "-m", "root(alpha): retire the alpha effort, its PR merged (rebased)", sh(o.main, "rev-parse", `${stale.commit}^{tree}`));
		sh(o.main, "push", "-q", "-f", "origin", `${oldCopy}:refs/heads/${r.via}`);
		await assert.rejects(retireEffort(o, "alpha", { merged: true, pr: "7" }), /nosedive\/katy\/retire\/alpha on origin isn't alpha's retire commit .*push origin --delete nosedive\/katy\/retire\/alpha, a branch delete, on the pilot's word/);
	} finally {
		t.done();
	}
});

test("established: false while an effort's root rides only its branch, true once the trunk holds it, false again once a retire took it off; retired still reads as before", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const c = await createEffort(o, "alpha");
		const row = async () => (await listEfforts(o)).efforts.find((e) => e.name === "alpha")!;
		const rpc = async (p: Record<string, unknown> = {}) => runCommand("efforts", p, { cwd: o.main });
		assert.equal((await row()).established, false, "minted on its branch, not merged");
		const j = await rpc();
		assert.deepEqual((j.efforts as { name: string; established: boolean }[]).map((e) => [e.name, e.established]), [["alpha", false]], "the rpc row carries it");
		assert.match(String(j.markdown), /alpha: .*branch only \(its root isn't on the trunk yet\)/);
		assert.doesNotMatch(String(j.markdown), /retired/);
		// Its root lands on the trunk (the PR merged): established once origin's trunk, as fetched, holds it.
		sh(t.remote, "update-ref", "refs/heads/main", c.commit, sh(t.remote, "rev-parse", "main"));
		assert.equal((await row()).established, false, "no network: origin's trunk as last fetched");
		sh(o.main, "fetch", "-q", "origin");
		assert.equal((await row()).established, true);
		assert.doesNotMatch(String((await rpc()).markdown), /branch only/);
		// Retired: the retire commit lands on the trunk, taking the root off. The row (its local branch still holds the
		// root) reads false again, and --match still names it retired, merged, as before.
		const r = await retireEffort(o, "alpha", { merged: true, pr: "7" });
		sh(o.main, "push", "-q", "origin", `${r.commit}:refs/heads/${r.via}`);
		sh(t.remote, "update-ref", "refs/heads/main", r.commit!, c.commit);
		sh(o.main, "fetch", "-q", "origin");
		assert.equal((await row()).established, false);
		assert.deepEqual((await rpc({ match: "alpha" })).retired, [{ name: "alpha", why: "merged" }]);
		// Its markdown says retired, not "branch only ... yet", with or without --match.
		for (const md of [String((await rpc()).markdown), String((await rpc({ match: "alpha" })).markdown)]) {
			assert.match(md, /alpha: .*not on the trunk \(retired\)/);
			assert.doesNotMatch(md, /branch only/);
		}
	} finally {
		t.done();
	}
});

test("isEstablished matches the trunk's roots by id, by path only for a root with no id", () => {
	const on = { ids: new Set(["a-id"]), paths: new Set(["efforts/a/1.md", "efforts/b/2.md"]) };
	assert.equal(isEstablished({ id: "a-id", path: "efforts/moved/1.md" }, on), true, "a moved root is still its id");
	assert.equal(isEstablished({ id: "c-id", path: "efforts/b/2.md" }, on), false, "another root at the same path isn't it");
	assert.equal(isEstablished({ id: "", path: "efforts/b/2.md" }, on), true);
	assert.equal(isEstablished({ id: "", path: "efforts/z/9.md" }, on), false);
});

test("trunkOf: origin/HEAD's branch when set; with none, main, or master when only master exists", async () => {
	const t = team(1);
	try {
		const m = t.machines[0]!.main;
		sh(m, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
		sh(m, "branch", "-q", "master");
		assert.equal(await trunkOf(m), "main", "origin/HEAD set");
		sh(m, "symbolic-ref", "-d", "refs/remotes/origin/HEAD");
		assert.equal(await trunkOf(m), "main", "no origin/HEAD, main and master both there");
		sh(m, "checkout", "-q", "master");
		sh(m, "branch", "-q", "-D", "main");
		sh(m, "update-ref", "-d", "refs/remotes/origin/main");
		assert.equal(await trunkOf(m), "master", "only master");
		sh(m, "branch", "-q", "-m", "master", "trunk");
		assert.equal(await trunkOf(m), "main", "neither: main, as before");
		sh(m, "update-ref", "refs/remotes/origin/trunk", "HEAD");
		sh(m, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
		assert.equal(await trunkOf(m), "trunk", "origin/HEAD wins");
	} finally {
		t.done();
	}
});

test("--retire after the trunk took a rewritten copy of the retire commit (rebased with new shas, or squashed): landed, no second PR", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const c = await createEffort(o, "bravo");
		sh(o.main, "push", "-q", "origin", `${c.commit}:refs/heads/main`);
		const r = await retireEffort(o, "bravo", { merged: true, pr: "9" });
		sh(o.main, "push", "-q", "origin", `${r.commit}:refs/heads/${r.via}`);
		// Another commit lands first, then the PR's rebase gives the retire commit a new sha (a squash would as well).
		const trunk = sh(t.remote, "rev-parse", "main");
		const other = sh(o.main, "commit-tree", "-p", trunk, "-m", "feat(x): other", sh(o.main, "rev-parse", `${trunk}^{tree}`));
		const copy = sh(o.main, "commit-tree", "-p", other, "-m", "root(bravo): retire the bravo effort", sh(o.main, "rev-parse", `${r.commit}^{tree}`));
		sh(o.main, "push", "-q", "origin", `${copy}:refs/heads/main`);
		const after = await retireEffort(o, "bravo", { merged: true, pr: "9" });
		assert.deepEqual([after.landed, after.commit], [true, copy]);
		assert.deepEqual(after.commands.map((x) => x.replace(/^git -C \S+ /, "")), ["push origin --delete nosedive/katy/retire/bravo", "push origin --delete nosedive/effort/bravo", "branch -D bravo"]);
	} finally {
		t.done();
	}
});

test("--retire --into: only once the retiring tip is in the live target's, off the current effort; it builds the target commit and the commands, pushing nothing", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const code = async (p: Promise<unknown>, want: string, why: RegExp) => {
			const e = (await p.then(() => null, (x: unknown) => x)) as { code?: string; message?: string } | null;
			assert.ok(e, `refused: ${want}`);
			assert.equal(e.code, want, e.message);
			assert.match(e.message!, why);
		};
		await createEffort(o, "bravo");
		// alpha starts at bravo's tip, as trial-effort started at example-effort's.
		await createEffort(o, "alpha", { from: "bravo" });
		const bravoTip = () => sh(o.main, "ls-remote", t.remote, "refs/heads/nosedive/effort/bravo").split(/\s/)[0];
		await code(retireEffortInto(o, "alpha", "main"), "invalid", /main, the hero mode, which isn't an effort/);
		await code(retireEffortInto(o, "alpha", "alpha"), "invalid", /alpha itself/);
		await code(retireEffortInto(o, "nope", "bravo"), "missing", /no effort named nope/);
		await code(retireEffortInto(o, "alpha", "nope"), "missing", /no effort named nope to retire alpha into/);
		await code(retireEffortInto(o, "alpha", "bravo"), "not-merged", /nosedive\/effort\/alpha isn't in nosedive\/effort\/bravo on origin: 2 of its commits/);
		// alpha's branch brought whole into bravo's (a fast-forward on origin).
		sh(o.main, "push", "-q", t.remote, "refs/remotes/origin/nosedive/effort/alpha:refs/heads/nosedive/effort/bravo");
		sh(o.main, "checkout", "-q", "alpha");
		await code(retireEffortInto(o, "alpha", "bravo"), "current", /alpha is the current effort/);
		sh(o.main, "checkout", "-q", "main");
		const before = bravoTip();
		const dry = await retireEffortInto(o, "alpha", "bravo", true);
		assert.deepEqual([dry.commit, dry.into, dry.commands.map((x) => x.replace(/^git -C \S+ /, ""))], [null, { effort: "bravo", branch: "nosedive/effort/bravo", tip: before }, ["push origin --delete nosedive/effort/alpha", "branch -D alpha"]]);
		const r = await retireEffortInto(o, "alpha", "bravo");
		assert.equal(sh(o.main, "rev-parse", `${r.commit}^`), before, "built on the target's tip");
		assert.match(sh(o.main, "log", "-1", "--format=%s", r.commit!), /^root\(alpha\): retire the alpha effort into bravo, its branch merged into nosedive\/effort\/bravo$/);
		const files = sh(o.main, "ls-tree", "-r", "--name-only", r.commit!);
		assert.equal(files.includes("efforts/alpha/"), false, "its directory goes");
		assert.equal(files.includes("efforts/bravo/"), true, "the target's stays");
		assert.doesNotMatch(sh(o.main, "show", `${r.commit}:.nosedive/config.yaml`), /efforts\/alpha\//, "and its roots line");
		assert.match(sh(o.main, "show", `${r.commit}:.nosedive/config.yaml`), /efforts\/bravo\//);
		assert.deepEqual(r.commands.map((x) => x.replace(/^git -C \S+ /, "")), [`push origin ${r.commit}:refs/heads/nosedive/effort/bravo`, "push origin --delete nosedive/effort/alpha", "branch -D alpha"]);
		assert.equal(bravoTip(), before, "nothing pushed");
		// Once that commit is on bravo, alpha's root is gone from it: nothing left to retire there.
		sh(o.main, "push", "-q", t.remote, `${r.commit}:refs/heads/nosedive/effort/bravo`);
		await code(retireEffortInto(o, "alpha", "bravo"), "not-on-target", /doesn't hold alpha's root/);
		// A target whose branch is gone from origin is retired.
		await createEffort(o, "gamma", { from: "bravo" });
		sh(o.main, "push", "-q", t.remote, "--delete", "nosedive/effort/bravo");
		await code(retireEffortInto(o, "gamma", "bravo"), "retired", /bravo's branch nosedive\/effort\/bravo is gone from origin: bravo is retired/);
	} finally {
		t.done();
	}
});

test("rootRemoval deletes an effort's own directory only, never kb/ or efforts/ whole; the old --retire keeps kb/ for a legacy root", async () => {
	assert.equal(rootRemoval("efforts/alpha/01a2.md", "alpha"), "efforts/alpha");
	assert.equal(rootRemoval("kb/01a2.md", "kb"), "kb/01a2.md");
	assert.equal(rootRemoval("efforts/01a2.md", "efforts"), "efforts/01a2.md");
	assert.equal(rootRemoval("kb/01a2.md", "legacy"), "kb/01a2.md");
	assert.equal(rootRemoval("efforts/other/01a2.md", "alpha"), "efforts/other/01a2.md");
	assert.equal(rootRemoval("01a2.md", "alpha"), "01a2.md");
	const t = team(1);
	try {
		const o = t.machines[0]!;
		// A legacy root kept in kb/, as the bridge cape's bridge:effort roots were.
		const base = sh(o.main, "rev-parse", "origin/main");
		const path = "kb/01a25000-0000-7000-8000-0000000000e1.md";
		const c = await bookkeepingCommit(o.main, base, { files: new Map([[path, effortDoc({ id: "01a25000-0000-7000-8000-0000000000e1", name: "kb", lead: "test-pilot", branch: "nosedive/effort/kb", gist: "g" })]]), config: (x) => addRootsLine(x, path), message: "legacy root\n" });
		sh(o.main, "push", "-q", t.remote, `${c}:refs/heads/main`);
		const r = await retireEffort(o, "kb", { merged: true, pr: "7" });
		const files = sh(o.main, "ls-tree", "-r", "--name-only", r.commit!).split("\n");
		assert.equal(files.includes(path), false, "its root goes");
		assert.ok(files.includes("kb/01a25000-0000-7000-8000-0000000000ae.md"), "the hero root in kb/ stays");
		assert.ok(files.includes("kb/01a25000-0000-7000-8000-000000000001.md"), "the pilot doc in kb/ stays");
	} finally {
		t.done();
	}
});

test("--retire --into refuses two efforts on one branch (it would delete the target's), and an origin out of reach apart from a retired target", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "bravo");
		// delta's root names bravo's branch: a second effort on it.
		const tip = sh(o.main, "rev-parse", "origin/nosedive/effort/bravo");
		const path = "efforts/delta/01a25000-0000-7000-8000-0000000000d1.md";
		const c = await bookkeepingCommit(o.main, tip, { files: new Map([[path, effortDoc({ id: "01a25000-0000-7000-8000-0000000000d1", name: "delta", lead: "test-pilot", branch: "nosedive/effort/bravo", gist: "g" })]]), config: (x) => addRootsLine(x, path), message: "delta\n" });
		sh(o.main, "push", "-q", t.remote, `${c}:refs/heads/nosedive/effort/bravo`);
		sh(o.main, "fetch", "-q", "origin");
		const e = (await retireEffortInto(o, "delta", "bravo").then(() => null, (x: unknown) => x)) as { code: string; message: string };
		assert.equal(e.code, "invalid");
		assert.match(e.message, /both on nosedive\/effort\/bravo: retiring delta into it would delete bravo's own branch/);
		await createEffort(o, "alpha", { from: "bravo" });
		const far = (await retireEffortInto({ ...o, remote: join(t.root, "nowhere.git") }, "alpha", "bravo").then(() => null, (x: unknown) => x)) as { code: string; message: string };
		assert.equal(far.code, "unreachable", far.message);
		assert.match(far.message, /can't read nosedive\/effort\/bravo from /);
	} finally {
		t.done();
	}
});

test("--retire --into deletes the idle local branches recording to the retired branch, and warns for a checked-out one or one with work the target lacks", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "bravo");
		await createEffort(o, "alpha", { from: "bravo" });
		sh(o.main, "push", "-q", t.remote, "refs/remotes/origin/nosedive/effort/alpha:refs/heads/nosedive/effort/bravo");
		const track = (b: string) => {
			sh(o.main, "config", `branch.${b}.remote`, "origin");
			sh(o.main, "config", `branch.${b}.merge`, "refs/heads/nosedive/effort/alpha");
		};
		// brij: idle, all in bravo. A feat home in a worktree, as dev-workflow's is. A branch with work bravo lacks.
		sh(o.main, "branch", "--no-track", "brij", "alpha");
		track("brij");
		const feat = "01a25000-0000-7000-8000-0000000000f1";
		sh(o.main, "branch", "--no-track", feat, "alpha");
		track(feat);
		const wt = join(t.root, "feat-wt");
		sh(o.main, "worktree", "add", "-q", wt, feat);
		sh(o.main, "branch", "--no-track", "ahead", "alpha");
		track("ahead");
		sh(o.main, "update-ref", "refs/heads/ahead", sh(o.main, "commit-tree", "-p", "refs/heads/ahead", "-m", "local work", sh(o.main, "rev-parse", "refs/heads/ahead^{tree}")));
		const r = await retireEffortInto(o, "alpha", "bravo", true);
		assert.deepEqual(r.commands.map((x) => x.replace(/^git -C \S+ /, "")), ["push origin --delete nosedive/effort/alpha", "branch -D alpha", "branch -D brij"]);
		assert.equal(r.warnings.length, 2, JSON.stringify(r.warnings));
		assert.match(r.warnings[0]!, /^01a25000-0000-7000-8000-0000000000f1 records to nosedive\/effort\/alpha and is checked out at .*feat-wt/);
		assert.match(r.warnings[1]!, /^ahead records to nosedive\/effort\/alpha and has 1 commit\(s\) bravo's branch lacks/);
		assert.match(r.run, /^A dry run: no commit and no push yet, so run none of these\. A real run builds the commit and puts its push to the target first/);
		assert.match((await retireEffortInto(o, "alpha", "bravo")).run, /^Run the commands in order and stop at the first failure: the push to the target first/);
	} finally {
		t.done();
	}
});

test("effortOfFeat: the effort whose root links the feat, or an ancestor, goals.feat", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const goal = "01a25000-0000-7000-8000-0000000000a1";
		const child = "01a25000-0000-7000-8000-0000000000c1";
		writeFileSync(join(o.main, "kb", `${child}.md`), `---\nkind: goal\nid: ${child}\nname: child\nlinks:\n  - kb/${goal}.md:\n      rel: parent.feat\n---\n`);
		const e = parseEffort(legacy.replace("kb/01a25b7b-0000-7000-8000-0000000000e3.md", `kb/${goal}.md`), "efforts/x.md")!;
		assert.equal((await effortOfFeat(o.main, [e], goal))?.name, "example-effort");
		assert.equal((await effortOfFeat(o.main, [e], child))?.name, "example-effort", "through its parent");
		assert.equal(await effortOfFeat(o.main, [e], "01a25000-0000-7000-8000-00000000dead"), null);
	} finally {
		t.done();
	}
});

// The effort kind katy declares, checked as text: katy has no YAML parser, and core enforces the kind's schema.
const capeDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const front = (text: string) => text.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "";
test("katy declares the effort kind: lead (or its deprecated pilot) and hero-branch (or its deprecated branch) required, hero-pr a URL (or a deprecated number), stage and find-work optional, with Drop when; the cape root links it", () => {
	const dir = join(capeDir, ".nosedive", "kinds");
	const f = readdirSync(dir).find((n) => /^name: effort$/m.test(front(readFileSync(join(dir, n), "utf8"))));
	assert.ok(f, "katy declares a kind named effort");
	const doc = readFileSync(join(dir, f), "utf8");
	const fm = front(doc);
	assert.match(fm, /^kind: kind$/m);
	assert.match(fm, /allOf:\n\s+- anyOf:\n\s+- required:\n\s+- lead\n\s+- required:\n\s+- pilot\n\s+- anyOf:\n\s+- required:\n\s+- hero-branch\n\s+- required:\n\s+- branch\n/);
	assert.match(fm, /lead:\n\s+type: string\n/);
	assert.match(fm, /pilot:\n\s+description: "Deprecated: lead's old name/);
	assert.match(doc, /^- `meta\.lead`: /m, "the About names lead");
	assert.match(fm, /hero-branch:\n\s+type: string\n/);
	assert.match(fm, /branch:\n\s+description: "Deprecated: /);
	assert.match(fm, /\n {6}hero-pr:\n\s+description: "Deprecated: [^"]*"\n\s+anyOf:\n\s+- type: string\n\s+pattern: .*pullrequest.*\n\s+- description: "Deprecated: [^"]*"\n\s+type: integer\n/);
	assert.match(fm, /\n {6}iterations:\n {8}type: array\n {8}items:\n {10}type: object\n {10}additionalProperties: false\n {10}required:\n {12}- n\n/, "katy#324: one entry per iteration");
	for (const p of ["hero-pr:", "find-work:", "key:", "label:", "hint:"]) assert.ok(fm.includes(p), p);
	assert.match(fm, /stage:\n\s+type: string\n\s+enum:\n\s+- design\n\s+- implement\n\s+- verify\n\s+- evaluate\n\s+default: design\n/);
	assert.match(doc, /^## Drop when$/m);
	assert.ok(readFileSync(join(capeDir, "kb", "01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1.md"), "utf8").includes(`.nosedive/kinds/${f}:\n      rel: kinds.feat`));
});

test("matchEfforts: an effort's name and gist against the pilot's words, best first; filler and the placeholder gist never match", () => {
	assert.equal(parseEffort(legacy, "p")!.gist, "g", "an effort's gist is read");
	assert.equal(parseEffort(effortDoc({ id: "i", name: "x", lead: "p", branch: "b", gist: 'Say "hi" to it' }), "p")!.gist, 'Say "hi" to it', "a quoted gist reads back");
	assert.deepEqual([...matchWords("The new Dashboards for an effort, and APIs")], ["dashboard", "api"]);
	const efforts = [
		{ name: "billing-api", gist: "The billing-api effort: say what it is for" },
		{ name: "reports", gist: "Monthly dashboards for the finance team" },
		{ name: "dashboards", gist: "Ops dashboards" },
		{ name: "onboarding", gist: "The onboarding effort: say what it is for" },
	];
	assert.deepEqual(matchEfforts(efforts, "finance dashboards"), [{ name: "dashboards", score: 3, words: ["dashboard"], weak: false }, { name: "reports", score: 2, words: ["finance", "dashboard"], weak: false }]);
	assert.deepEqual(matchEfforts(efforts, "say what the effort is for"), [], "the placeholder gist's words are filler");
	assert.deepEqual(matchEfforts(efforts, "Billing"), [{ name: "billing-api", score: 3, words: ["billing"], weak: false }]);
});

test("matchWords and matchEfforts: verbs of work are filler, plurals agree, 2-letter name segments match, a lone gist word is weak", () => {
	assert.deepEqual([...matchWords("fix, add, update, improve, use, support: you just also not")], [], "verbs of work and fillers drop out");
	assert.deepEqual(["policies", "boxes", "branches", "reports", "classes", "issues", "status", "analysis"].map((w) => [...matchWords(w)][0]), ["policy", "box", "branch", "report", "class", "issue", "status", "analysis"]);
	assert.deepEqual([...matchWords("ui and ci in db")], [], "2-letter words drop without a name segment");
	assert.deepEqual([...matchWords("ui and ci in db", new Set(["ci"]))], ["ci"]);
	const efforts = [{ name: "ci-gates", gist: "Gates that guard every land" }, { name: "privacy", gist: "Cookie policy pages" }, { name: "reports", gist: "Monthly finance pages" }];
	assert.deepEqual(matchEfforts(efforts, "fix the CI"), [{ name: "ci-gates", score: 3, words: ["ci"], weak: false }]);
	assert.deepEqual(matchEfforts(efforts, "update the cookie policies"), [{ name: "privacy", score: 2, words: ["cookie", "policy"], weak: false }]);
	assert.deepEqual(matchEfforts(efforts, "landing pages"), [{ name: "privacy", score: 1, words: ["page"], weak: true }, { name: "reports", score: 1, words: ["page"], weak: true }], "one gist word alone is weak");
});

test("typoDistance and typoBudget: inserts, deletes, changes and swaps count 1 each; under 5 letters none, from 5 one, from 7 two, none with a digit", () => {
	assert.deepEqual([["matrix", "matrix"], ["matrx", "matrix"], ["matrixx", "matrix"], ["matrex", "matrix"], ["mtarix", "matrix"], ["martixc", "matrix"]].map(([a, b]) => typoDistance(a!, b!, 2)), [0, 1, 1, 1, 1, 2]);
	assert.equal(typoDistance("pipeline", "pipe", 2), 3, "past the most it stops at max + 1");
	assert.deepEqual(["dive", "bills", "billng", "martixc", "dashbords", "12345", "v2release"].map(typoBudget), [0, 1, 1, 2, 2, 0, 0], "a word with a digit has none");
});

test("matchEfforts: a typo of 5 letters or more matches, marked fuzzy, and never makes a match strong; short and filler words still match only exactly", () => {
	const efforts = [{ name: "device-matrix", gist: "Which devices run which build" }, { name: "billing", gist: "Invoices and refunds" }, { name: "ci-gates", gist: "Gates that guard every land" }];
	assert.deepEqual(matchEfforts(efforts, "dive martixc"), [{ name: "device-matrix", score: 3, words: [], weak: true, fuzzy: ["martixc→matrix"] }], "a 7-letter word two edits off: a mention, never the recommendation");
	assert.deepEqual(matchEfforts(efforts, "invoces"), [{ name: "billing", score: 1, words: [], weak: true, fuzzy: ["invoces→invoice"] }], "one edit off as singulars, reported as typed");
	assert.deepEqual(matchEfforts(efforts, "matrx devices"), [{ name: "device-matrix", score: 6, words: ["device"], weak: false, fuzzy: ["matrx→matrix"] }], "strong on its exact word alone (the effort's name); the typo adds score only");
	assert.deepEqual(matchEfforts(efforts, "billng refunds"), [{ name: "billing", score: 4, words: ["refund"], weak: true, fuzzy: ["billng→billing"] }], "one gist word exact plus a typo of the name: still weak");
	assert.deepEqual(matchEfforts(efforts, "matrex"), [{ name: "device-matrix", score: 3, words: [], weak: true, fuzzy: ["matrex→matrix"] }], "a 6-letter word one edit off");
	assert.deepEqual(matchEfforts(efforts, "metrex"), [], "a 6-letter word two edits off: no match");
	assert.deepEqual(matchEfforts(efforts, "gats"), [], "under 5 letters, exact only");
	assert.deepEqual(matchEfforts(efforts, "gards"), [], "5 letters, two edits from gates and guard");
	assert.deepEqual(matchEfforts(efforts, "fixs the efort"), [], "filler, and typos too short, never match");
	assert.deepEqual(matchEfforts(efforts, "billing"), [{ name: "billing", score: 3, words: ["billing"], weak: false }], "an exact match has no fuzzy");
	assert.deepEqual(matchEfforts(efforts, "billing biling"), matchEfforts(efforts, "billing"), "an effort word counts once, however many of the pilot's words hit it");
});

test("matchEfforts: a real word is no typo of another, numbers match exactly, and a typo is tried as typed and singular", () => {
	const settings = { name: "user-settings", gist: "Settings page for each user" };
	assert.deepEqual(matchEfforts([settings], "testing page flow"), [{ name: "user-settings", score: 4, words: ["page"], weak: true, fuzzy: ["testing→setting"] }], "one gist word and a typo: never recommended");
	const tests = { name: "e2e-tests", gist: "Testing every page flow" };
	assert.deepEqual(matchEfforts([settings, tests], "testing page flow"), [{ name: "e2e-tests", score: 3, words: ["testing", "page", "flow"], weak: false }, { name: "user-settings", score: 1, words: ["page"], weak: true }], "testing is another effort's word, so no typo of setting");
	const ticket = { name: "ticket-12346", gist: "Ticket 12346 rollout" };
	assert.deepEqual(matchEfforts([ticket], "12345"), [], "a number is no typo of another");
	assert.deepEqual(matchEfforts([ticket], "12346"), [{ name: "ticket-12346", score: 3, words: ["12346"], weak: false }]);
	assert.deepEqual(matchEfforts([{ name: "release-process", gist: "How a release ships" }], "proces"), [{ name: "release-process", score: 3, words: [], weak: true, fuzzy: ["proces→process"] }], "one edit off as typed (its singular, proce, is two)");
	assert.deepEqual(matchEfforts([{ name: "dashboards", gist: "Ops dashboards" }], "dashbords"), [{ name: "dashboards", score: 3, words: [], weak: true, fuzzy: ["dashbords→dashboard"] }], "reported as typed, matched as singular");
});

test("an effort's lead: meta.lead, else the deprecated meta.pilot (warned of once per doc); lead wins when both are set", () => {
	const doc = (id: string, meta: string) => `---\nkind: katy:effort\nid: ${id}\nname: alpha\ngist: "a"\nmeta:\n${meta}  hero-branch: nosedive/effort/alpha\n---\n\n# Alpha\n`;
	const warned: string[] = [];
	const sink = legacyLead.warn;
	legacyLead.warn = (line) => void warned.push(line);
	try {
		// Only pilot: it still resolves, as the lead, and katy warns once for that doc however often it reads it.
		const old = doc("01a25000-0000-7000-8000-0000000001a1", "  pilot: alex\n");
		const a = parseEffort(old, "efforts/alpha/a.md")!;
		parseEffort(old, "efforts/alpha/a.md");
		assert.deepEqual([a.lead, a.deprecated], ["alex", ["pilot"]]);
		assert.equal(warned.length, 1, "one warning for the doc, read twice");
		assert.match(warned[0]!, /^katy: effort root efforts\/alpha\/a\.md \(01a25000-0000-7000-8000-0000000001a1\) names its lead as meta\.pilot, which is deprecated: rename it meta\.lead/);
		// Another doc with only pilot warns on its own.
		parseEffort(doc("01a25000-0000-7000-8000-0000000001a2", "  pilot: alex\n"), "efforts/alpha/b.md");
		assert.equal(warned.length, 2, "once per doc");
		// Only lead: resolves silently.
		const now = parseEffort(doc("01a25000-0000-7000-8000-0000000001a3", "  lead: sam\n"), "efforts/alpha/c.md")!;
		assert.deepEqual([now.lead, now.deprecated], ["sam", []]);
		// Both: lead wins, silently.
		const both = parseEffort(doc("01a25000-0000-7000-8000-0000000001a4", "  pilot: alex\n  lead: sam\n"), "efforts/alpha/d.md")!;
		assert.deepEqual([both.lead, both.deprecated], ["sam", []]);
		assert.equal(warned.length, 2, "lead alone or with pilot: no warning");
		// Neither: not an effort.
		assert.equal(parseEffort(doc("01a25000-0000-7000-8000-0000000001a5", ""), "efforts/alpha/e.md"), null);
	} finally {
		legacyLead.warn = sink;
	}
});

test("writers emit meta.lead: a new root, and a handover renames a deprecated meta.pilot where it stands", () => {
	const made = effortDoc({ id: "i", name: "alpha", lead: "alex", branch: "nosedive/effort/alpha", gist: "g" });
	assert.match(made, /^meta:\n {2}lead: alex\n {2}hero-branch: nosedive\/effort\/alpha$/m);
	assert.doesNotMatch(made, /^ {2}pilot:/m);
	const old = "---\nkind: katy:effort\nid: x\nname: alpha\nmeta:\n  pilot: alex\n  hero-branch: b\n---\n\n# Alpha\n\n  pilot: in the body\n";
	assert.equal(withLead(old, "sam"), "---\nkind: katy:effort\nid: x\nname: alpha\nmeta:\n  lead: sam\n  hero-branch: b\n---\n\n# Alpha\n\n  pilot: in the body\n", "renamed in place; the body untouched");
	const both = "---\nkind: katy:effort\nid: x\nname: alpha\nmeta:\n  pilot: alex\n  lead: alex\n  hero-branch: b\n---\n";
	assert.equal(withLead(both, "sam"), "---\nkind: katy:effort\nid: x\nname: alpha\nmeta:\n  lead: sam\n  hero-branch: b\n---\n", "pilot dropped beside lead");
	assert.equal(withLead(made, "sam"), made.replace("lead: alex", "lead: sam"));
});

test("an effort's lead is read and written only as a direct key of meta: an indented lead or pilot line elsewhere is neither", () => {
	// A block-scalar gist whose text holds an indented `lead:` line, before a root still on the deprecated meta.pilot.
	const doc = "---\nkind: katy:effort\nid: 01a25000-0000-7000-8000-0000000001b1\nname: alpha\ngist: |\n  lead: mallory\n  pilot: mallory\nmeta:\n  pilot: alex\n  hero-branch: b\n---\n\n# Alpha\n";
	const sink = legacyLead.warn;
	legacyLead.warn = () => {};
	try {
		const e = parseEffort(doc, "efforts/alpha/a.md")!;
		assert.deepEqual([e.lead, e.deprecated], ["alex", ["pilot"]], "the gist's line never names the lead");
	} finally {
		legacyLead.warn = sink;
	}
	assert.equal(withLead(doc, "sam"), "---\nkind: katy:effort\nid: 01a25000-0000-7000-8000-0000000001b1\nname: alpha\ngist: |\n  lead: mallory\n  pilot: mallory\nmeta:\n  lead: sam\n  hero-branch: b\n---\n\n# Alpha\n", "a handover renames meta.pilot and leaves the gist alone");
	assert.equal(setMeta(doc, "hero-pr", "https://example.test/o/r/pull/1").split("\n").slice(5, 11).join("\n"), "  lead: mallory\n  pilot: mallory\nmeta:\n  pilot: alex\n  hero-branch: b\n  hero-pr: https://example.test/o/r/pull/1", "setMeta adds to meta, never into the gist");
});

test("an effort root's meta: hero-branch and the current iteration's hero-pr as a URL; the deprecated branch still read, the old hero-pr not", () => {
	const doc = (meta: string) => `---\nkind: katy:effort\nid: 01a25000-0000-7000-8000-0000000000e9\nname: alpha\ngist: "a"\nmeta:\n  lead: test-pilot\n${meta}---\n\n# Alpha\n`;
	const gh = "https://github.com/example-owner/example-hero/pull/41";
	const ado = "https://dev.azure.com/example-org/example-project/_git/hero/pullrequest/77";
	const its = (url: string) => `  current-iteration: 1\n  iterations:\n    - n: 1\n      hero-pr: ${url}\n`;
	const now = parseEffort(doc(`  hero-branch: nosedive/effort/alpha\n${its(gh)}`), "p")!;
	assert.deepEqual([now.branch, now.heroPr, now.heroPrUrl, now.deprecated], ["nosedive/effort/alpha", 41, gh, []]);
	const az = parseEffort(doc(`  hero-branch: b\n${its(`"${ado}"`)}`), "p")!;
	assert.deepEqual([az.heroPr, az.heroPrUrl], [77, ado]);
	const old = parseEffort(doc("  branch: nosedive/effort/alpha\n  hero-pr: 12\n"), "p")!;
	assert.deepEqual([old.branch, old.heroPr, old.heroPrUrl, old.deprecated, old.legacyIterations], ["nosedive/effort/alpha", null, null, ["branch"], ["hero-pr"]], "the old hero-pr is no longer read");
	const both = parseEffort(doc("  hero-branch: new\n  branch: old\n"), "p")!;
	assert.deepEqual([both.branch, both.heroPr, both.deprecated], ["new", null, []], "hero-branch wins; no PR yet");
	assert.equal(parseEffort(doc("  hero-pr: 3\n"), "p"), null, "no branch at all: not an effort");
	assert.deepEqual(heroPrOf("https://example.test/not-a-pr"), { heroPr: null, heroPrUrl: null, bare: false });
	assert.deepEqual(heroPrOf("0"), { heroPr: null, heroPrUrl: null, bare: false });
	// The same case-sensitive pattern as the kind's schema, so what katy reads as a URL is what the schema accepts.
	const pattern = new RegExp(readFileSync(join(capeDir, ".nosedive", "kinds", "01a25bfc-3708-7610-a3e8-ba64a97a03b1.md"), "utf8").match(/^ +pattern: (\^https:.*)$/m)![1]!);
	for (const v of [gh, ado, `${gh}/`, "HTTPS://github.com/o/r/pull/1", "https://github.com/o/r/PULL/1", "https://dev.azure.com/o/p/_git/r/pullRequest/1", "https://example.test/x"]) assert.equal(heroPrOf(v).heroPrUrl !== null, pattern.test(v), v);
	const upgraded = withHeroPr(doc("  branch: nosedive/effort/alpha\n  stage: design\n"), gh);
	assert.match(upgraded, new RegExp(`meta:\\n  lead: test-pilot\\n  hero-branch: nosedive/effort/alpha\\n  stage: design\\n  current-iteration: 1\\n  iterations:\\n    - n: 1\\n      hero-pr: ${gh}\\n`), "branch renamed where it stands, the PR on the current entry");
	assert.deepEqual(parseEffort(upgraded, "p")!.deprecated, []);
});

test("withClosedIteration: a close marks the closed entry merged and adds n+1 with no PR; the host's PR wins (katy#301, katy#324)", () => {
	const doc = (meta: string) => `---\nkind: katy:effort\nid: 01a25000-0000-7000-8000-0000000000ea\nname: alpha\ngist: "a"\nmeta:\n  lead: test-pilot\n  hero-branch: b\n${meta}links:\n  - kb/g.md:\n      rel: goals.feat\n---\n\n# Alpha\n`;
	const pr = (n: number) => `https://github.com/example-owner/example-hero/pull/${n}`;
	const on3 = (url: string) => `  current-iteration: 3\n  iterations:\n    - n: 3\n      hero-pr: ${url}\n`;
	// The PR the host says merged wins over the entry's own; an entry PR of another number isn't kept as merged.
	const stale = parseEffort(withClosedIteration(doc(on3(pr(7))), 3, 4, { id: "9", url: pr(9) }, "2026-12-18"), "p")!;
	assert.deepEqual([stale.heroPr, stale.lastPr, stale.currentIteration], [null, { number: 9, url: pr(9), state: "merged", iteration: 3 }, 4]);
	const other = parseEffort(withClosedIteration(doc(on3(pr(7))), 3, 4, { id: "9" }, "2026-12-18"), "p")!;
	assert.deepEqual([other.heroPr, other.lastPr, other.iterations.find((e) => e.n === 3)], [null, null, { n: 3, heroPr: null, heroPrUrl: null, state: "merged", closed: "2026-12-18", workPrs: [] }], "no URL for #9, and #7 isn't it: no PR kept");
	const own = parseEffort(withClosedIteration(doc(on3(pr(7))), 3, 4, {}, "2026-12-18"), "p")!;
	assert.deepEqual(own.lastPr, { number: 7, url: pr(7), state: "merged", iteration: 3 }, "no id given: the entry's own PR");
	// The meta keys around the pair and the links stay as they were; a root with none gets the pair at meta's end.
	assert.equal(withClosedIteration(doc("  stage: design\n"), 1, 2, {}, "2026-12-18"), doc("  stage: design\n  current-iteration: 2\n  iterations:\n    - n: 2\n      hero-pr: null\n    - n: 1\n      hero-pr: null\n      state: merged\n      closed: 2026-12-18\n"));
});
