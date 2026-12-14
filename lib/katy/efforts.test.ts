import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runCommand } from "./commands.ts";
import { addRootsLine, assignEfforts, bookkeepingCommit, endedTips, iterationBranchesOn, canMove, createEffort, dashEfforts, diverToken, dropRootsLine, effortDoc, effortName, effortOfFeat, findWorkFor, isEffortBranch, iterationIn, iterationOf, listEfforts, markerFile, matchEfforts, matchWords, modeOf, parseEffort, readEfforts, readMarker, renderEfforts, retireEffort, retireEffortInto, rootRemoval, rootsOf, setMeta, STAGES, switchEffort, watchEffort, workBranchOf } from "./efforts.ts";
import { endIteration } from "./iterate.ts";
import { DIVE_BRANCH } from "./gitx.ts";
import { commit, EMAIL, sh, team } from "./test-team.ts";
import { findWorkIn } from "./find-work.ts";
import { findHero } from "./hero.ts";
import { planSwitch, prepareSwitch } from "./switchover.ts";
import { currentEffortName } from "./team.ts";

// Ported from an earlier bridge cape's tests. Every remote is a temp bare repo.

const legacy = `---\nkind: bridge:effort\nid: 01a2\nname: example-effort\ngist: "g"\nmeta:\n  pilot: other-pilot\n  branch: nosedive/pilot/other-pilot\n  hero-pr: 1234\n  find-work:\n    - key: a\n      label: A thing\n      hint: Do it\nlinks:\n  - kb/01a25b7b-0000-7000-8000-0000000000e3.md:\n      rel: goals.feat\n---\n\n# x\n`;

test("parseEffort reads the kind's meta (katy's, and the bridge cape's bridge:effort unchanged), and effortName refuses bad names", () => {
	const e = parseEffort(legacy, "efforts/example-effort/01a2.md")!;
	assert.deepEqual({ name: e.name, pilot: e.pilot, branch: e.branch, heroPr: e.heroPr, stage: e.stage, findWork: e.findWork, goals: e.goals }, { name: "example-effort", pilot: "other-pilot", branch: "nosedive/pilot/other-pilot", heroPr: 1234, stage: "design", findWork: [{ key: "a", label: "A thing", hint: "Do it" }], goals: ["kb/01a25b7b-0000-7000-8000-0000000000e3.md"] });
	for (const kind of ["katy:effort", "effort", "bridge:effort"]) assert.equal(parseEffort(legacy.replace("kind: bridge:effort", `kind: ${kind}`), "p")?.name, "example-effort", kind);
	assert.equal(parseEffort(legacy.replace("kind: bridge:effort", "kind: other:effort"), "p"), null, "another cape's effort kind isn't katy's");
	const doc = (stage: string) => parseEffort(`---\nkind: katy:effort\nid: x\nname: n\nmeta:\n  pilot: p\n  branch: b\n  stage: ${stage}\n---\n`, "p")!.stage;
	assert.deepEqual(["design", "implement", "verify", "evaluate", "bogus"].map(doc), ["design", "implement", "verify", "evaluate", "design"], "a stage, design when unknown");
	assert.equal(parseEffort("---\nkind: memo\nid: x\nname: n\n---\n", "p"), null);
	assert.equal(parseEffort("---\nkind: katy:effort\nid: x\nname: n\nmeta:\n  pilot: p\n---\n", "p"), null, "no branch");
	for (const bad of ["Bad", "state", "main", "-x", "x".repeat(41), "01a25154-0000-7000-8000-0000000000e1", "nosedive-0123456789ab-x"]) assert.ok(effortName(bad), bad);
	assert.equal(effortName("example-effort"), null);
	assert.match(effortDoc({ id: "i", name: "x-y", pilot: "p", branch: "b", gist: "g" }), /^---\nkind: katy:effort\n/);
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

test("setMeta sets, adds and removes one meta key, leaving the rest", () => {
	const t = setMeta(legacy, "hero-pr", "7");
	assert.match(t, /^ {2}hero-pr: 7$/m);
	assert.ok(t.includes("    - key: a\n      label: A thing"));
	const added = setMeta("---\nkind: katy:effort\nid: x\nname: n\nmeta:\n  pilot: p\n  branch: b\n  find-work:\n    - key: k\n      label: L\n      hint: H\nlinks:\n  - kb/g.md:\n      rel: goals.feat\n---\n\n# N\n", "hero-pr", "9");
	assert.match(added, /find-work:\n {4}- key: k\n {6}label: L\n {6}hint: H\n {2}hero-pr: 9\nlinks:/);
	assert.doesNotMatch(setMeta(t, "hero-pr", null), /hero-pr/);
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

test("--new makes the root, its roots line, the branch and its first iteration branch; takes --branch, --pilot and --from; refuses bad names, the trunk and duplicates", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const c = await createEffort(o, "alpha");
		assert.equal(c.branch, "nosedive/effort/alpha");
		assert.deepEqual([c.iteration, c.iterationBranch], [1, "nosedive/effort/alpha.1"]);
		assert.ok(c.pushed);
		assert.equal(sh(o.main, "ls-remote", t.remote, "refs/heads/nosedive/effort/alpha").split(/\s/)[0], c.commit);
		assert.equal(sh(o.main, "ls-remote", t.remote, "refs/heads/nosedive/effort/alpha.1").split(/\s/)[0], c.commit, "<branch>.1 is created at the same commit");
		assert.match(sh(o.main, "show", `${c.commit}:.nosedive/config.yaml`), /roots:\n {2}- kb\/[0-9a-f-]+\.md\n {2}- efforts\/alpha\/[0-9a-f-]+\.md/);
		assert.match(sh(o.main, "show", `${c.commit}:${c.path}`), /^---\nkind: katy:effort\n[\s\S]*\n {2}branch: nosedive\/effort\/alpha\n {2}iteration: 1\n---/);
		const e = (await listEfforts(o)).efforts;
		assert.deepEqual(e.map((x) => [x.name, x.pilot, x.branch, x.local, x.heroPr, x.iteration, x.iterationBranch]), [["alpha", o.pilot, "nosedive/effort/alpha", "alpha", null, 1, "nosedive/effort/alpha.1"]]);
		assert.equal(sh(o.main, "rev-parse", "--abbrev-ref", "alpha@{upstream}"), "origin/nosedive/effort/alpha.1", "the local branch, named after the effort, records to its iteration branch");
		assert.equal(sh(o.main, "rev-parse", "alpha@{upstream}"), c.commit);
		assert.equal(sh(o.main, "ls-remote", t.remote, "refs/heads/main").split(/\s/)[0], sh(o.main, "rev-parse", "origin/main"), "the trunk is untouched");
		await assert.rejects(createEffort(o, "alpha"), /already an effort named alpha/);
		await assert.rejects(createEffort(o, "Bad Name"), /isn't an effort name/);
		await assert.rejects(createEffort(o, "beta", { branch: "main" }), /is the trunk/);
		await assert.rejects(createEffort(o, "beta", { branch: "nosedive/effort/alpha" }), /already has the branch/);
		// Any branch: an existing origin branch is built on and not pushed; its first iteration branch is created.
		sh(o.main, "push", "-q", t.remote, "origin/main:refs/heads/nosedive/pilot/test-pilot");
		const b = await createEffort(o, "beta", { branch: "nosedive/pilot/test-pilot" });
		assert.equal(b.pushed, false);
		assert.equal(sh(o.main, "ls-remote", t.remote, "refs/heads/nosedive/pilot/test-pilot").split(/\s/)[0], sh(o.main, "rev-parse", "origin/main"), "the existing branch is untouched");
		assert.equal(sh(o.main, "rev-parse", "--abbrev-ref", "beta@{upstream}"), "origin/nosedive/pilot/test-pilot.1");
		assert.equal(sh(o.main, "rev-parse", "beta"), sh(o.main, "rev-parse", "origin/nosedive/pilot/test-pilot.1"), "the root rides the iteration branch");
		// An effort on its one branch (no meta.iteration), as an older katy made it: no iteration branch.
		const old = await createEffort(o, "epsilon", { iterations: false });
		assert.deepEqual([old.iteration, old.iterationBranch], [null, null]);
		assert.equal(sh(o.main, "rev-parse", "--abbrev-ref", "epsilon@{upstream}"), "origin/nosedive/effort/epsilon");
		assert.doesNotMatch(sh(o.main, "show", `${old.commit}:${old.path}`), /iteration:/);
		assert.equal(sh(o.main, "ls-remote", t.remote, "refs/heads/nosedive/effort/epsilon.*"), "");
		// --from another effort's tip, --pilot another pilot.
		const g = await createEffort(o, "gamma", { from: "alpha", pilot: "someone-else" });
		assert.equal(g.base, c.commit, "gamma starts at alpha's tip");
		assert.equal(g.pilot, "someone-else");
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
		const c = await createEffort(o, "alpha", { iterations: false });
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

test("an effort of another pilot is refused, naming its pilot; a branch only origin has gets a local branch", async () => {
	const t = team(2);
	try {
		const [a, b] = t.machines as [(typeof t.machines)[0], (typeof t.machines)[0]];
		await createEffort(a, "alpha", { iterations: false });
		sh(a.main, "switch", "-q", "alpha");
		const root = sh(a.main, "ls-files", "efforts").split("\n")[0]!;
		writeFileSync(join(a.main, root), readFileSync(join(a.main, root), "utf8").replace(`pilot: ${a.pilot}`, "pilot: someone-else"));
		sh(a.main, "commit", "-qam", "handover");
		sh(a.main, "push", "-q", t.remote, "alpha:refs/heads/main");
		sh(b.main, "pull", "-q");
		await assert.rejects(switchEffort(b, "alpha"), /someone-else's this week/);
		assert.equal((await listEfforts(b)).efforts[0]!.mine, false);
		// Back to b's pilot: b has no local branch, only origin's; the switch makes one recording to it.
		await createEffort(a, "beta", { iterations: false });
		sh(b.main, "fetch", "-q", "origin");
		const s = await switchEffort(b, "beta");
		assert.equal(s.branch, "beta");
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

test("findWorkFor: an effort's own list, its stage's defaults without one, tidy only in main mode", () => {
	const e = (findWork: { key: string; label: string; hint: string }[], stage: (typeof STAGES)[number] = "design") => ({ name: "x", id: "i", path: "p", kind: "katy:effort", gist: "g", pilot: "p", branch: "b", heroPr: 5, stage, findWork, goals: [], iteration: null });
	const own = [{ key: "a", label: "A", hint: "h" }];
	assert.deepEqual(findWorkFor({ mode: "effort", effort: e(own, "verify"), branch: "b" }), { effort: "x", heroPr: 5, stage: "verify", mode: "effort", categories: own }, "an own list wins over the stage's");
	const keys = (stage: (typeof STAGES)[number]) => findWorkFor({ mode: "effort", effort: e([], stage), branch: "b" }).categories.map((c) => c.key);
	assert.deepEqual(keys("design"), ["shape", "tidy", "pick"]);
	assert.deepEqual(keys("implement"), ["finish", "bugs", "tests", "tidy", "pick"]);
	assert.deepEqual(keys("verify"), ["live-checks", "review", "gates", "pick"]);
	assert.deepEqual(keys("evaluate"), ["friction", "defects", "tidy", "pick"]);
	for (const s of STAGES) for (const c of findWorkFor({ mode: "effort", effort: e([], s), branch: "b" }).categories) assert.ok(/^[a-z][a-z0-9-]*$/.test(c.key) && c.label && c.hint, `${s}: ${c.key}`);
	assert.deepEqual(findWorkFor({ mode: "hero", branch: "main" }).categories.map((c) => c.key), ["tidy"]);
	assert.equal(findWorkFor({ mode: "none", branch: "x" }).categories.length, 6);
});

test("--assign applies a dash's meta.efforts: one commit per effort whose pilot differs, on its branch, and the plain push for katy to run", async () => {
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
		assert.match(sh(o.main, "show", `${a.commit}:${path}`), /^ {2}pilot: someone-else$/m);
		assert.deepEqual(sh(o.main, "diff", "--name-only", `${a.commit}^`, a.commit!), path, "only the root changes");
		await assert.rejects(assignEfforts(o, "kb/none.md"), /no doc/);
	} finally {
		t.done();
	}
});

test("--retire needs a merged PR and the root on the trunk; it builds the trunk commit and the commands, pushing nothing", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const c = await createEffort(o, "alpha", { iterations: false });
		await assert.rejects(retireEffort(o, "alpha", { merged: false, pr: null }), /hasn't merged/);
		await assert.rejects(retireEffort(o, "alpha", { merged: true, pr: "7" }), /doesn't hold alpha's root yet/);
		sh(o.main, "push", "-q", t.remote, `${c.commit}:refs/heads/main`);
		const before = sh(o.main, "ls-remote", t.remote, "refs/heads/main").split(/\s/)[0];
		const r = await retireEffort(o, "alpha", { merged: true, pr: "7" });
		assert.equal(sh(o.main, "ls-tree", "-r", "--name-only", r.commit!).includes("efforts/"), false, "its directory goes");
		assert.doesNotMatch(sh(o.main, "show", `${r.commit}:.nosedive/config.yaml`), /efforts\//, "and its roots line");
		assert.deepEqual(r.commands.map((x) => x.replace(/^git -C \S+ /, "")), [`push origin ${r.commit}:refs/heads/main`, "push origin --delete nosedive/effort/alpha", "branch -D alpha"]);
		assert.equal(sh(o.main, "ls-remote", t.remote, "refs/heads/main").split(/\s/)[0], before, "nothing pushed");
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
		await createEffort(o, "bravo", { iterations: false });
		// alpha starts at bravo's tip, as trial-effort started at example-effort's.
		await createEffort(o, "alpha", { from: "bravo", iterations: false });
		const bravoTip = () => sh(o.main, "ls-remote", t.remote, "refs/heads/nosedive/effort/bravo").split(/\s/)[0];
		await code(retireEffortInto(o, "alpha", "main"), "invalid", /main, the hero mode, which isn't an effort/);
		await code(retireEffortInto(o, "alpha", "alpha"), "invalid", /alpha itself/);
		await code(retireEffortInto(o, "nope", "bravo"), "missing", /no effort named nope/);
		await code(retireEffortInto(o, "alpha", "nope"), "missing", /no effort named nope to retire alpha into/);
		await code(retireEffortInto(o, "alpha", "bravo"), "not-merged", /nosedive\/effort\/alpha isn't in nosedive\/effort\/bravo on origin: 1 of its commits/);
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
		assert.match(sh(o.main, "log", "-1", "--format=%s", r.commit!), /^feat\(alpha\): retire the alpha effort into bravo, its branch merged into nosedive\/effort\/bravo$/);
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
		await createEffort(o, "gamma", { from: "bravo", iterations: false });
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
		const c = await bookkeepingCommit(o.main, base, { files: new Map([[path, effortDoc({ id: "01a25000-0000-7000-8000-0000000000e1", name: "kb", pilot: "test-pilot", branch: "nosedive/effort/kb", gist: "g" })]]), config: (x) => addRootsLine(x, path), message: "legacy root\n" });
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
		const c = await bookkeepingCommit(o.main, tip, { files: new Map([[path, effortDoc({ id: "01a25000-0000-7000-8000-0000000000d1", name: "delta", pilot: "test-pilot", branch: "nosedive/effort/bravo", gist: "g" })]]), config: (x) => addRootsLine(x, path), message: "delta\n" });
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
		await createEffort(o, "bravo", { iterations: false });
		await createEffort(o, "alpha", { from: "bravo", iterations: false });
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
test("katy declares the effort kind: pilot and branch required, hero-pr, stage and find-work optional, with Drop when; the cape root links it", () => {
	const dir = join(capeDir, ".nosedive", "kinds");
	const f = readdirSync(dir).find((n) => /^name: effort$/m.test(front(readFileSync(join(dir, n), "utf8"))));
	assert.ok(f, "katy declares a kind named effort");
	const doc = readFileSync(join(dir, f), "utf8");
	const fm = front(doc);
	assert.match(fm, /^kind: kind$/m);
	assert.match(fm, /required:\n\s+- pilot\n\s+- branch\n/);
	for (const p of ["hero-pr:", "find-work:", "key:", "label:", "hint:"]) assert.ok(fm.includes(p), p);
	assert.match(fm, /stage:\n\s+type: string\n\s+enum:\n\s+- design\n\s+- implement\n\s+- verify\n\s+- evaluate\n\s+default: design\n/);
	assert.match(doc, /^## Drop when$/m);
	assert.ok(readFileSync(join(capeDir, "kb", "01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1.md"), "utf8").includes(`.nosedive/kinds/${f}:\n      rel: kinds.feat`));
});

// ---- iterations: <branch>.<n> is where work lands

test("iterations: meta.iteration parses as a positive integer; the iteration branch is <branch>.<n>, and any of them is the effort's", () => {
	const doc = (meta: string) => parseEffort(`---\nkind: katy:effort\nid: x\nname: n\nmeta:\n  pilot: p\n  branch: nosedive/effort/n\n${meta}---\n`, "p")!;
	assert.equal(doc("  iteration: 3\n").iteration, 3);
	for (const bad of ["0", "-1", "two", "1.5"]) assert.equal(doc(`  iteration: ${bad}\n`).iteration, null, bad);
	assert.equal(doc("").iteration, null, "absent: the effort works on its one branch");
	assert.equal(iterationOf("12"), 12);
	const e = { branch: "nosedive/effort/n", iteration: 2 };
	assert.equal(workBranchOf(e), "nosedive/effort/n.2");
	assert.equal(workBranchOf({ ...e, iteration: null }), "nosedive/effort/n", "no meta.iteration: its one branch");
	assert.equal(iterationIn(e, "nosedive/effort/n.7"), 7);
	for (const b of ["nosedive/effort/n", "nosedive/effort/n.1", "nosedive/effort/n.42"]) assert.ok(isEffortBranch(e, b), b);
	for (const b of ["nosedive/effort/n.x", "nosedive/effort/n.0", "nosedive/effort/nn.1", "nosedive/effort/n/1", null]) assert.ok(!isEffortBranch(e, b), String(b));
});

test("iterations: switching away and back lands on <name> tracking the current iteration; another machine's stale checkout moves on, never stranding a commit", async () => {
	const t = team(2);
	try {
		const [a, b] = t.machines as [typeof t.machines[0], typeof t.machines[0]];
		const B = "nosedive/effort/alpha";
		const upstream = (dir: string) => sh(dir, "rev-parse", "--abbrev-ref", "alpha@{upstream}");
		await createEffort(a, "alpha");
		await switchEffort(a, "alpha");
		// a works and pushes to .1.
		commit(a.main, "feat(x.y): one", { "x.txt": "1\n" });
		sh(a.main, "push", "-q", "origin", `HEAD:refs/heads/${B}.1`);
		sh(b.main, "fetch", "-q", "origin");
		// b focuses on alpha too: its local branch, named after the effort, is made from the iteration branch.
		const sb = await switchEffort(b, "alpha");
		assert.deepEqual([sb.branch, sb.switched, upstream(b.main), sh(b.main, "rev-parse", "HEAD")], ["alpha", true, `origin/${B}.1`, sh(a.main, "rev-parse", "HEAD")]);
		await switchEffort(b, "hero");
		// a ends the iteration.
		const ended = await endIteration(a, (await readEfforts(a)).find((e) => e.name === "alpha")!);
		assert.equal(ended.iterationBranch, `${B}.2`);
		assert.equal(upstream(a.main), `origin/${B}.2`);
		// a switches away and back: on alpha, tracking .2, nothing moved.
		await switchEffort(a, "hero");
		const back = await switchEffort(a, "alpha");
		assert.deepEqual([back.branch, back.iteration ?? null, upstream(a.main), sh(a.main, "rev-parse", "HEAD")], ["alpha", null, `origin/${B}.2`, ended.tip]);
		// b's alpha still tracks .1, all its commits on origin: the switch moves it onto .2.
		sh(b.main, "fetch", "-q", "origin");
		assert.equal((await modeOf(b)).mode, "hero");
		const moved = await switchEffort(b, "alpha");
		assert.deepEqual([moved.branch, moved.iteration?.branch, moved.iteration?.reset?.to, upstream(b.main), sh(b.main, "rev-parse", "HEAD")], ["alpha", `${B}.2`, ended.tip, `origin/${B}.2`, ended.tip]);
		const row = (await listEfforts(b)).efforts.find((e) => e.name === "alpha")!;
		assert.deepEqual([row.current, row.iteration, row.iterationBranch], [true, 2, `${B}.2`]);
		assert.match(renderEfforts(await listEfforts(b)), /\*\*alpha\*\* \(current\): stage design, pilot test-pilot \(you\), branch nosedive\/effort\/alpha, iteration 2 \(nosedive\/effort\/alpha\.2\),/);
		// A checkout recording to the iteration branch reads as the effort in find work too (which reads its push target).
		sh(b.main, "config", "push.default", "upstream");
		assert.equal(findWorkIn({ dir: b.main }, undefined, b.pilot)?.effort, "alpha");
		// A commit on a stale checkout that origin lacks: the switch refuses rather than strand it.
		await switchEffort(b, "hero");
		sh(b.main, "branch", "-f", "alpha", `origin/${B}.1`);
		sh(b.main, "branch", "--set-upstream-to", `origin/${B}.1`, "alpha");
		sh(b.main, "switch", "-q", "alpha");
		commit(b.main, "feat(x.y): local only", { "y.txt": "y\n" });
		sh(b.main, "switch", "-q", "main");
		await assert.rejects(switchEffort(b, "alpha"), /holds 1 commit\(s\) that neither nosedive\/effort\/alpha\.2 nor nosedive\/effort\/alpha\.1's ended tip has: .*nothing moved$/);
		assert.equal(upstream(b.main), `origin/${B}.1`, "left as it was");
	} finally {
		t.done();
	}
});

test("iterations: the effort switchover fetches the iteration branch and says where work lands; retiring deletes the iteration branches", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const B = "nosedive/effort/alpha";
		const c = await createEffort(o, "alpha");
		sh(o.main, "branch", "-D", "alpha");
		const r = await prepareSwitch(findHero(o.main, { ...process.env, NOSEDIVE_HERO: "" }), await planSwitch(o, "alpha"));
		assert.equal(r.state, "ready", JSON.stringify(r));
		assert.equal(sh(o.main, "rev-parse", "--abbrev-ref", "alpha@{upstream}"), `origin/${B}.1`);
		assert.match(String(r.text), /on `alpha` \(recording to `nosedive\/effort\/alpha\.1`, iteration 1 of `nosedive\/effort\/alpha`/);
		const efforts = await runCommand("efforts", {}, { cwd: o.main });
		assert.deepEqual([efforts.effort, efforts.iteration, efforts.iterationBranch], ["alpha", 1, `${B}.1`]);
		await switchEffort(o, "hero");
		sh(o.main, "push", "-q", t.remote, `${c.commit}:refs/heads/main`);
		sh(o.main, "push", "-q", t.remote, `${c.commit}:refs/heads/${B}.2`);
		const retired = await retireEffort(o, "alpha", { merged: true, pr: "7" }, true);
		assert.deepEqual(retired.commands.map((x) => x.replace(/^git -C \S+ /, "")), [`push origin --delete ${B}`, `push origin --delete ${B}.1`, `push origin --delete ${B}.2`, "branch -D alpha"]);
	} finally {
		t.done();
	}
});

test("iterations: a stale checkout moves only inside an ended tip; a failed switch moves nothing; retire keeps an iteration branch with unended work; branch names can't clash", async () => {
	const t = team(2);
	try {
		const [a, b] = t.machines as [typeof t.machines[0], typeof t.machines[0]];
		const B = "nosedive/effort/alpha";
		const upstream = (dir: string) => sh(dir, "rev-parse", "--abbrev-ref", "alpha@{upstream}");
		await createEffort(a, "alpha");
		await switchEffort(a, "alpha");
		commit(a.main, "feat(x.y): one", { "x.txt": "1\n" });
		sh(a.main, "push", "-q", "origin", `HEAD:refs/heads/${B}.1`);
		const ended = await endIteration(a, (await readEfforts(a)).find((e) => e.name === "alpha")!);
		// Late work pushed to .1 after it ended: on origin, but never compacted. b follows .1 there.
		sh(b.main, "fetch", "-q", "origin");
		sh(b.main, "switch", "-q", "-c", "alpha", `origin/${B}.1`);
		commit(b.main, "feat(x.y): late", { "late.txt": "late\n" });
		sh(b.main, "push", "-q", "origin", `HEAD:refs/heads/${B}.1`);
		sh(b.main, "switch", "-q", "main");
		await assert.rejects(switchEffort(b, "alpha"), /holds 1 commit\(s\) that neither nosedive\/effort\/alpha\.2 nor nosedive\/effort\/alpha\.1's ended tip has/);
		assert.equal(upstream(b.main), `origin/${B}.1`);
		// Without the late commit, but with an untracked file in the switch's way: refused, and nothing moved.
		sh(b.main, "branch", "-f", "alpha", ended.ended.tip);
		writeFileSync(join(b.main, "x.txt"), "mine\n");
		await assert.rejects(switchEffort(b, "alpha"), /untracked files/);
		assert.deepEqual([sh(b.main, "rev-parse", "alpha"), upstream(b.main), sh(b.main, "rev-parse", "--abbrev-ref", "HEAD")], [ended.ended.tip, `origin/${B}.1`, "main"], "the branch, its upstream and the checkout are as they were");
		rmSync(join(b.main, "x.txt"));
		const moved = await switchEffort(b, "alpha");
		assert.deepEqual([moved.iteration?.reset?.to, upstream(b.main)], [ended.tip, `origin/${B}.2`]);
		// Retiring: .1 holds the late commit the review branch lacks, so it's kept and named; .2 (nothing new) is deleted.
		await switchEffort(b, "hero");
		await switchEffort(a, "hero");
		sh(a.main, "push", "-q", t.remote, `${ended.tip}:refs/heads/main`);
		const r = await retireEffort(a, "alpha", { merged: true, pr: "7" }, true);
		assert.deepEqual(r.commands.map((x) => x.replace(/^git -C \S+ /, "")).filter((x) => /--delete/.test(x)), [`push origin --delete ${B}`, `push origin --delete ${B}.2`]);
		assert.match(r.warnings.join("\n"), /^nosedive\/effort\/alpha\.1 holds 1 commit\(s\) nosedive\/effort\/alpha lacks/);
		// An effort's branch can't be another's iteration branch, nor the reverse.
		await assert.rejects(createEffort(a, "beta", { branch: `${B}.3` }), /clashes with the effort alpha's branch/);
		await createEffort(a, "gamma", { branch: "nosedive/effort/g.7" });
		await assert.rejects(createEffort(a, "delta", { branch: "nosedive/effort/g" }), /clashes with the effort gamma's branch nosedive\/effort\/g\.7/);
	} finally {
		t.done();
	}
});

test("matchEfforts: an effort's name and gist against the pilot's words, best first; filler and the placeholder gist never match", () => {
	assert.equal(parseEffort(legacy, "p")!.gist, "g", "an effort's gist is read");
	assert.equal(parseEffort(effortDoc({ id: "i", name: "x", pilot: "p", branch: "b", gist: 'Say "hi" to it' }), "p")!.gist, 'Say "hi" to it', "a quoted gist reads back");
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

test("iterations: a switch onto the current iteration never fast-forwards to the old one first; endedTips reads only bump commits; listing iteration branches fails loudly", async () => {
	const t = team(2);
	try {
		const [a, b] = t.machines as [typeof t.machines[0], typeof t.machines[0]];
		const B = "nosedive/effort/alpha";
		const c = await createEffort(a, "alpha");
		await switchEffort(a, "alpha");
		commit(a.main, "feat(x.y): one", { "x.txt": "1\n" });
		sh(a.main, "push", "-q", "origin", `HEAD:refs/heads/${B}.1`);
		const ended = await endIteration(a, (await readEfforts(a)).find((e) => e.name === "alpha")!);
		// Late work on .1 after it ended; b's alpha is still at the mint, behind both iterations.
		sh(b.main, "fetch", "-q", "origin");
		sh(b.main, "switch", "-q", "-c", "late", `origin/${B}.1`);
		commit(b.main, "feat(x.y): late", { "late.txt": "late\n" });
		sh(b.main, "push", "-q", "origin", `HEAD:refs/heads/${B}.1`);
		sh(b.main, "switch", "-q", "main");
		sh(b.main, "branch", "-q", "alpha", c.commit);
		sh(b.main, "branch", "--set-upstream-to", `origin/${B}.1`, "alpha");
		sh(b.main, "fetch", "-q", "origin");
		const s = await switchEffort(b, "alpha", { forward: true });
		assert.deepEqual([sh(b.main, "rev-parse", "HEAD"), sh(b.main, "rev-parse", "--abbrev-ref", "alpha@{upstream}"), s.diverged ?? null], [ended.tip, `origin/${B}.2`, null], "on .2's tip, the late .1 work never pulled in");
		assert.equal(sh(b.main, "log", "--format=%s", "HEAD").includes("late"), false);
		// endedTips: the bump commit's trailer counts; the same trailer on any other commit doesn't.
		sh(b.main, "commit", "-q", "--allow-empty", "-m", `feat(alpha): a note\n\nIteration-Ended: ${B}.2 ${"f".repeat(40)}`);
		const tips = await endedTips(b.main, { branch: B }, "HEAD");
		assert.deepEqual([...tips], [[`${B}.1`, ended.ended.tip]]);
		await assert.rejects(iterationBranchesOn(b.main, join(t.root, "no-such-remote.git"), { branch: B }), (e: Error & { code?: string }) => e.code === "unreachable");
	} finally {
		t.done();
	}
});
