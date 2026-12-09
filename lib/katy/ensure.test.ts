import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ADO_LIMIT, BODY_MAX, compose, ensurePr, featDocs, featPath, isRecord, OVERVIEW_CLOSE, OVERVIEW_OPEN, overviewOf } from "./ensure.ts";
import { providerFor, type PrProvider, type Runner } from "./pr.ts";
import { fakeHost, PILOT, sh, team } from "./test-team.ts";

// Ported from team-nosedive's bridge --ensure-pr tests (b79ea27a). Every remote here is a temp bare repo, and az and gh
// are fakes (test-team.ts): no real PR is ever looked up or made.

const ADO = "ablcode@vs-ssh.visualstudio.com:v3/ablcode/Lucid/nosedive";
const GH = "git@github.com:o/hero.git";
const BRANCH = `nosedive/pilot/${PILOT}`;

/** The provider an origin URL picks, on a fake CLI. */
const prov = (url: string, run: Runner): PrProvider => {
	const p = providerFor(url, { run });
	if (!p.provider) throw new Error(p.hint);
	return p.provider;
};

/** A hero whose origin (a bare repo) has main and the pilot branch, feat commits ahead plus nosedive's records. */
function hero(feats: [string, string][] = [["chat.bridge.dev-workflow", "a chat"], ["state.bridge.dev-workflow", "the pilot's state"]]) {
	const t = team(1);
	const a = t.machines[0]!;
	sh(a.main, "checkout", "-q", "-b", "bridge");
	sh(a.main, "commit", "-q", "--allow-empty", "-m", "jump(abcdef.chat.bridge.dev-workflow): someone picked it up");
	feats.forEach(([feat, text], i) => {
		writeFileSync(join(a.main, `f${i}.txt`), text);
		sh(a.main, "add", ".");
		sh(a.main, "commit", "-q", "-m", `feat(${feat}): ${text}`);
	});
	sh(a.main, "commit", "-q", "--allow-empty", "-m", "feat(abcdef.chat.bridge.dev-workflow): crud meta");
	sh(a.main, "commit", "-q", "--allow-empty", "-m", "land(abcdef.chat.bridge.dev-workflow): someone landed it");
	sh(a.main, "push", "-q", "origin", `bridge:${BRANCH}`);
	return { t, a };
}

test("isRecord leaves out nosedive's records and kb bookkeeping, keeps the changes", () => {
	for (const s of ["jump(abc.x): picked", "land(abc.x): landed", "pack(abc.x): p", "bail(abc.x): b", "seed: render", "feat(abc.x): pass turn", "feat(abc.x): crud meta", "feat(x): drop its landed dive 1ecb28", "feat(x): plan dive 0ff08c, hero docs"]) assert.ok(isRecord(s), s);
	for (const s of ["feat(chat.bridge): a chat", "fix: something", "feat(x): crude oil"]) assert.ok(!isRecord(s), s);
});

test("compose groups the changes by feat, names the feats in the title, and never says draft", () => {
	const c = compose({
		branch: "nosedive/pilot/dan-stace",
		target: "main",
		subjects: ["jump(abcdef.chat.bridge.dev-workflow): picked", "feat(chat.bridge.dev-workflow): threads", "feat(state.bridge.dev-workflow): the state ref", "feat(d31246.chat.bridge.dev-workflow): Esc undoes", "fix the readme"],
		shortstat: " 3 files changed, 10 insertions(+), 2 deletions(-)\n",
		dirstat: "  66.6% capes/bridge/src/\n  33.3% kb/\n",
	});
	assert.equal(c.title, "nosedive/pilot/dan-stace: chat, state");
	assert.match(c.body, /^Changes on `nosedive\/pilot\/dan-stace` not yet on `main` \(3 files changed, 10 insertions\(\+\), 2 deletions\(-\)\), by feat:/);
	assert.match(c.body, /\n## dev-workflow\n\n### bridge\n\n#### chat\nEsc undoes\n\n#### state\nthe state ref\n\n## Other\nfix the readme\n/, "nested headers by the name's chain, each gist under its own, Other last");
	assert.match(c.body, /Where: `capes\/bridge\/src\/` 66\.6%, `kb\/` 33\.3% of the files changed\./);
	assert.ok(!c.body.includes(OVERVIEW_OPEN), "no overview, no markers");
	const g = compose({ branch: "b", target: "main", subjects: ["feat(chat.bridge.dev-workflow): threads"], shortstat: "", dirstat: "", gists: { "chat.bridge.dev-workflow": `A chat with the pilot ${"and more ".repeat(30)}` } });
	const line = g.body.split("\n")[g.body.split("\n").indexOf("#### chat") + 1]!;
	assert.match(line, /^A chat with the pilot and more .*…$/, "the feat's gist, clipped");
	assert.ok(line.length < 200, `${line.length} < 200`);
	assert.ok(!c.body.includes("picked"), "nosedive's records are left out");
	assert.ok(!/draft/i.test(c.title + c.body), "never says draft");
});

test("compose says when there's nothing to merge, and keeps a long description under the cap", () => {
	const empty = compose({ branch: "nosedive/pilot/p", target: "main", subjects: [], shortstat: "", dirstat: "" });
	assert.equal(empty.title, "nosedive/pilot/p: no changes from main");
	assert.match(empty.body, /Nothing to merge/);
	const many = Array.from({ length: 400 }, (_, i) => `feat(f${i % 60}.x): change number ${i} with a fairly long line of text to fill it up`);
	const big = compose({ branch: "nosedive/pilot/p", target: "main", subjects: many, shortstat: "", dirstat: "" });
	assert.ok(big.body.length <= BODY_MAX, `${big.body.length} <= ${BODY_MAX}`);
	assert.ok(big.truncated > 0, "feat lines were cut");
	assert.match(big.body, new RegExp(`\\n…and ${big.truncated} more feats, cut to keep the description under ${ADO_LIMIT} characters\\.`));
	assert.equal(big.body.split("\n").filter((l) => /^### f\d+$/.test(l)).length, 60 - big.truncated, "every feat is shown or counted, headers included in the cap");
	assert.ok(big.body.includes("### f0\n"), "the first feats are kept, the last cut");
	assert.ok(!big.body.includes("### f59\n"));
	assert.ok(!/\n\n\n/.test(big.body), "no run of blank lines where cut lines were");
	assert.match(big.body, /\nUpdated by `katy:pr --ensure` whenever `nosedive\/pilot\/p` is pushed\.$/);
	assert.match(big.title, /and 55 more$/);
});

test("katy:pr --ensure creates the PR as a draft on Azure DevOps when none is open, then leaves it alone", async () => {
	const { t, a } = hero();
	try {
		const host = fakeHost();
		const r = await ensurePr({ main: a.main, branch: BRANCH, provider: prov(ADO, host.run) });
		assert.equal(r.action, "created");
		assert.deepEqual([r.status, r.id, r.draft, r.branch, r.target, r.commits], ["open", "41", true, BRANCH, "main", 5]);
		assert.equal(r.url, "https://dev.azure.com/ablcode/Lucid/_git/nosedive/pullrequest/41");
		const create = host.calls.find((c) => c[3] === "create")!;
		assert.deepEqual(create.slice(0, 15), ["az", "repos", "pr", "create", "--organization", "https://dev.azure.com/ablcode", "--project", "Lucid", "--repository", "nosedive", "--source-branch", BRANCH, "--target-branch", "main", "--title"]);
		assert.deepEqual(create.slice(-6), ["--draft", "true", "--squash", "true", "-o", "json"], "a draft, squashed on merge");
		assert.equal(host.prs[0]!.title, `${BRANCH}: chat, state`);
		assert.match(host.prs[0]!.body, /#### chat\na chat\n/);
		assert.ok(!/draft/i.test(host.prs[0]!.body));

		const n = host.calls.length;
		const again = await ensurePr({ main: a.main, branch: BRANCH, provider: prov(ADO, host.run) });
		assert.equal(again.action, "unchanged", "rerun: nothing to do");
		assert.deepEqual(host.calls.slice(n).map((c) => c[3]), ["list", "show"], "only the lookup and the whole description's read ran");
	} finally {
		t.done();
	}
});

test("katy:pr --ensure refreshes the title and description after a push, on GitHub, and dry-run changes nothing", async () => {
	const { t, a } = hero();
	try {
		const host = fakeHost([{ id: "7", title: "old title", body: "Draft: old", draft: false, branch: BRANCH, target: "main", state: "open" }]);
		writeFileSync(join(a.main, "more.txt"), "more");
		sh(a.main, "add", ".");
		sh(a.main, "commit", "-q", "-m", "feat(approvals.bridge.dev-workflow): approve on the page");
		sh(a.main, "push", "-q", "origin", `bridge:${BRANCH}`);

		const dry = await ensurePr({ main: a.main, branch: BRANCH, provider: prov(GH, host.run), dryRun: true });
		assert.equal(dry.action, "would-update");
		assert.equal(host.prs[0]!.title, "old title", "dry-run edits nothing");

		const r = await ensurePr({ main: a.main, branch: BRANCH, provider: prov(GH, host.run) });
		assert.equal(r.action, "updated");
		assert.deepEqual([r.id, r.draft, r.url], ["7", false, "https://github.com/o/hero/pull/7"]);
		const edit = host.calls.find((c) => c[2] === "edit")!;
		assert.deepEqual(edit.slice(0, 5), ["gh", "pr", "edit", "7", "--repo"]);
		assert.equal(host.prs[0]!.title, `${BRANCH}: chat, state, approvals`);
		assert.match(host.prs[0]!.body, /#### approvals\napprove on the page\n/);
		assert.ok(!host.calls.some((c) => c.includes("create")), "never a second PR");
	} finally {
		t.done();
	}
});

test("katy:pr --ensure makes no PR when the branch holds nothing the trunk lacks", async () => {
	const t = team(1);
	try {
		const a = t.machines[0]!;
		sh(a.main, "push", "-q", "origin", `main:${BRANCH}`);
		const host = fakeHost();
		const r = await ensurePr({ main: a.main, branch: BRANCH, provider: prov(ADO, host.run) });
		assert.deepEqual([r.status, r.action, r.commits], ["none", "nothing-to-merge", 0]);
		assert.ok(!host.calls.some((c) => c.includes("create")));
	} finally {
		t.done();
	}
});

test("katy:pr --ensure fails with a hint: no pilot branch, a foreign origin, a logged-out CLI, a refused create", async () => {
	const t = team(1);
	try {
		const a = t.machines[0]!;
		const noBranch = await ensurePr({ main: a.main, branch: BRANCH, provider: prov(ADO, fakeHost().run) });
		assert.equal(noBranch.action, "failed");
		assert.match(noBranch.hint!, /couldn't fetch main and nosedive\/pilot\/test-pilot .*is nosedive\/pilot\/test-pilot pushed/);
		const foreign = providerFor("/tmp/x.git");
		assert.match(foreign.provider ? "" : foreign.hint, /neither Azure DevOps nor GitHub/);
	} finally {
		t.done();
	}
	const { t: t2, a } = hero();
	try {
		const out = await ensurePr({ main: a.main, branch: BRANCH, provider: prov(ADO, fakeHost([], { list: "ERROR: Please run 'az login' to setup account." }).run) });
		assert.deepEqual([out.status, out.action], ["unknown", "failed"]);
		assert.match(out.hint!, /isn't logged in: run az login/);
		const refused = await ensurePr({ main: a.main, branch: BRANCH, provider: prov(ADO, fakeHost([], { create: "TF401179: An active pull request already exists" }).run) });
		assert.equal(refused.action, "failed");
		assert.match(refused.hint!, /az couldn't create the PR: TF401179/);
	} finally {
		t2.done();
	}
});

test("katy:pr --ensure refuses, with a hint, a branch that is mostly another pilot's, so it never duplicates that pilot's PR", async () => {
	const { t, a } = hero();
	try {
		// Dan's branch holds the bridge; the teammate branched from it (the trunk lacks it) and added one commit.
		sh(a.main, "push", "-q", "origin", "bridge:refs/heads/nosedive/pilot/dan-stace");
		sh(a.main, "push", "-q", "origin", `--delete`, BRANCH);
		writeFileSync(join(a.main, "mine.txt"), "mine");
		sh(a.main, "add", ".");
		sh(a.main, "commit", "-q", "-m", "feat(pilots): add test-pilot's pilot doc");
		sh(a.main, "push", "-q", "origin", `bridge:${BRANCH}`);
		const host = fakeHost();
		for (const dryRun of [true, false]) {
			const r = await ensurePr({ main: a.main, branch: BRANCH, provider: prov(ADO, host.run), dryRun });
			assert.equal(r.action, "refused", `dryRun ${dryRun}`);
			assert.match(r.hint!, /5 of nosedive\/pilot\/test-pilot's 6 commits not on main are nosedive\/pilot\/dan-stace's, whose own PR into main carries them: no PR made/);
		}
		assert.ok(!host.calls.some((c) => c.includes("create")), "no duplicate PR");

		// Mostly its own work: made as usual.
		for (let i = 0; i < 6; i++) {
			writeFileSync(join(a.main, `own${i}.txt`), String(i));
			sh(a.main, "add", ".");
			sh(a.main, "commit", "-q", "-m", `feat(own.dev-workflow): change ${i}`);
		}
		sh(a.main, "push", "-q", "origin", `bridge:${BRANCH}`);
		assert.equal((await ensurePr({ main: a.main, branch: BRANCH, provider: prov(ADO, host.run) })).action, "created");
	} finally {
		t.done();
	}
});

test("overviewOf reads the overview between its markers, and none without them", () => {
	assert.equal(overviewOf(`${OVERVIEW_OPEN}\r\n## What you get\r\n\n![flow](u)\r\n${OVERVIEW_CLOSE}\n\nChanges on …`), "## What you get\n\n![flow](u)");
	assert.equal(overviewOf("Changes on `b` not yet on `main`, by feat:"), null);
	assert.equal(overviewOf(undefined), null);
	assert.equal(overviewOf(`${OVERVIEW_OPEN}\n${OVERVIEW_CLOSE}`), "");
});

test("katy:pr --ensure keeps the overview across regenerations, sets it with overview, and clears it with an empty one", async () => {
	const { t, a } = hero();
	try {
		const host = fakeHost();
		// Past the 400 characters Azure DevOps's list shows: kept whole only because the whole description is read.
		const overview = `## What the team gets\n\nOne chat for the pilot.\n\n![flow](https://dev.azure.com/ablcode/Lucid/_apis/git/repositories/nosedive/pullRequests/41/attachments/ab12cd34-flow.png)\n\n${"Fewer words. ".repeat(40)}`;
		assert.equal((await ensurePr({ main: a.main, branch: BRANCH, provider: prov(ADO, host.run), overview })).action, "created");
		assert.ok(host.prs[0]!.body.startsWith(`${OVERVIEW_OPEN}\n${overview.trim()}\n${OVERVIEW_CLOSE}\n\nChanges on`), "the overview first, between its markers");

		// A push adds a feat: the changes are regenerated, the overview kept as it was.
		writeFileSync(join(a.main, "more.txt"), "more");
		sh(a.main, "add", ".");
		sh(a.main, "commit", "-q", "-m", "feat(approvals.bridge.dev-workflow): approve on the page");
		sh(a.main, "push", "-q", "origin", `bridge:${BRANCH}`);
		const r = await ensurePr({ main: a.main, branch: BRANCH, provider: prov(ADO, host.run) });
		assert.equal(r.action, "updated");
		assert.equal(overviewOf(host.prs[0]!.body), overview.trim());
		assert.match(host.prs[0]!.body, /#### approvals\napprove on the page\n/);
		assert.equal((await ensurePr({ main: a.main, branch: BRANCH, provider: prov(ADO, host.run) })).action, "unchanged");

		// The pilot edits the overview on the PR's page: kept too.
		host.prs[0]!.body = host.prs[0]!.body.replace("One chat for the pilot.", "One chat, edited by hand.");
		assert.equal((await ensurePr({ main: a.main, branch: BRANCH, provider: prov(ADO, host.run) })).action, "unchanged");
		assert.match(overviewOf(host.prs[0]!.body)!, /edited by hand/);
		assert.match(host.prs[0]!.body, /\nEverything below the overview is updated by `katy:pr --ensure`/);

		assert.equal((await ensurePr({ main: a.main, branch: BRANCH, provider: prov(ADO, host.run), overview: "" })).action, "updated");
		assert.ok(!host.prs[0]!.body.includes(OVERVIEW_OPEN), "an empty overview clears it");
		assert.ok(host.prs[0]!.body.startsWith("Changes on"));
	} finally {
		t.done();
	}
});

test("katy:pr --ensure caps the description under Azure DevOps's limit: it cuts whole feats, never the overview", async () => {
	const feats: [string, string][] = Array.from({ length: 50 }, (_, i) => [`f${i}.bridge.dev-workflow`, `change ${i}`]);
	const { t, a } = hero(feats);
	try {
		const host = fakeHost();
		const overview = `## What the team gets\n\n${"A sentence the pilot reads. ".repeat(125)}`;
		const r = await ensurePr({ main: a.main, branch: BRANCH, provider: prov(ADO, host.run), overview });
		assert.equal(r.action, "created");
		assert.ok(host.prs[0]!.body.length <= BODY_MAX, `${host.prs[0]!.body.length} <= ${BODY_MAX}`);
		assert.equal(overviewOf(host.prs[0]!.body), overview.trim(), "the overview is whole");
		assert.ok((r.truncated ?? 0) > 0, "some feats were cut");
		assert.match(r.hint!, new RegExp(`${r.truncated} feats cut to keep the description under ${ADO_LIMIT} characters`));
		assert.match(host.prs[0]!.body, new RegExp(`\\n…and ${r.truncated} more feats, cut to keep the description under ${ADO_LIMIT} characters\\.`));

		// An overview that leaves no room fails, and the PR is left as it was.
		const before = host.prs[0]!.body;
		const huge = await ensurePr({ main: a.main, branch: BRANCH, provider: prov(ADO, host.run), overview: "x".repeat(BODY_MAX) });
		assert.equal(huge.action, "failed");
		assert.match(huge.hint!, new RegExp(`the overview is ${BODY_MAX} characters, leaving no room for the changes under the ${BODY_MAX}-character cap: shorten it to at most \\d+`));
		assert.equal(host.prs[0]!.body, before, "untouched");
	} finally {
		t.done();
	}
});

test("featDocs reads each feat doc's gist and parent on the branch, dives and the hero left out; the PR nests by it", async () => {
	const { t, a } = hero();
	try {
		sh(a.main, "switch", "-q", "bridge");
		const kb = join(a.main, "kb");
		mkdirSync(kb, { recursive: true });
		writeFileSync(join(kb, "f1.md"), '---\nkind: goal\nid: 1\nname: chat.bridge.dev-workflow\ngist: "The pilot\'s chat, \\"quoted\\""\n---\n# Chat\n');
		writeFileSync(join(kb, "f2.md"), "---\nkind: nosedive-legacy:dive\nid: 2\nname: chat.bridge.dev-workflow\ngist: a dive, not the feat\n---\n");
		writeFileSync(join(kb, "f3.md"), "---\nkind: memo\nid: 3\nname: state.bridge.dev-workflow\ngist: The pilot's state\nlinks:\n  - kb/f4.md:\n      rel: parent.feat\n---\n");
		// The parent's real name differs from the children's suffix: the kb wins over the name.
		writeFileSync(join(kb, "f4.md"), "---\nkind: nosedive-cape\nid: 4\nname: bridge.dev-workflow\ngist: The bridge\nlinks:\n  - kb/f1.md:\n      rel: child.feat\n  - kb/f5.md:\n      rel: parent.feat\n---\n");
		writeFileSync(join(kb, "f5.md"), "---\nkind: area\nid: 5\nname: tools\ngist: Our tools\n---\n");
		writeFileSync(join(kb, "f6.md"), "---\nkind: hero\nid: 6\nname: team\nlinks:\n  - kb/f5.md:\n      rel: child.feat\n---\n");
		sh(a.main, "add", ".");
		sh(a.main, "commit", "-q", "-m", "feat(chat.bridge.dev-workflow): the docs");
		sh(a.main, "push", "-q", "origin", `bridge:${BRANCH}`);
		sh(a.main, "fetch", "-q", "origin");
		const { gist: g, parent } = await featDocs(a.main, `origin/${BRANCH}`);
		assert.equal(g["chat.bridge.dev-workflow"], 'The pilot\'s chat, "quoted"', "the feat's, not its dive's");
		assert.equal(g["state.bridge.dev-workflow"], "The pilot's state");
		assert.equal(parent["state.bridge.dev-workflow"], "bridge.dev-workflow", "parent.feat");
		assert.equal(parent["chat.bridge.dev-workflow"], "bridge.dev-workflow", "linked as a child.feat");
		assert.equal(parent["bridge.dev-workflow"], "tools");
		assert.equal(parent.tools, undefined, "the hero is no header");
		assert.deepEqual(featPath("chat.bridge.dev-workflow", parent), ["tools", "bridge", "chat"]);
		assert.deepEqual(featPath("old.bridge.dev-workflow", parent), ["tools", "bridge", "old"], "a dropped feat goes under its nearest known ancestor");
		assert.deepEqual(featPath("a.b.c.d.e.f.g"), ["g", "f", "e", "d", "c", "b", "a"], "no kb: the name read backwards");
		const host = fakeHost();
		await ensurePr({ main: a.main, branch: BRANCH, provider: prov(ADO, host.run) });
		assert.match(host.prs[0]!.body, /\n## tools\n\n### bridge\n\n#### chat\nThe pilot's chat, "quoted"\n\n#### state\nThe pilot's state\n/);
	} finally {
		t.done();
	}
});

test("compose caps headers at ######, and gives a feat that is also a parent its gist before its children", () => {
	const c = compose({
		branch: "b",
		target: "main",
		subjects: ["feat(orchestrate.bridge.dev-workflow): run the day", "feat(bridge.dev-workflow): the bridge", "feat(a.b.c.d.e.f.g): deep"],
		shortstat: "",
		dirstat: "",
	});
	assert.match(c.body, /\n## dev-workflow\n\n### bridge\nthe bridge\n\n#### orchestrate\nrun the day\n/);
	assert.match(c.body, /\n## g\n\n### f\n\n#### e\n\n##### d\n\n###### c\n\n###### b\n\n###### a\ndeep\n/);
	assert.ok(!c.body.includes("#######"));
});
