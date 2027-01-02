import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { MMDC_MISSING, mmdcRenderer } from "./diagram.ts";
import { absoluteLinks, ADO_LIMIT, BODY_MAX, capOf, checkLength, compose, effortDescription, GITHUB_BODY_MAX, STATE_CONCURRENCY, STATE_DEADLINE_MS, STATE_LOOKUPS, diagramHash, diagramImages, ensurePr, featDocs, featPath, isRecord, OVERVIEW_CLOSE, OVERVIEW_OPEN, overviewOf, picturesOf, prStateOf, prStates, summariseEffort, workPrGroups } from "./ensure.ts";
import { currentWorkPrs } from "./effort-root.ts";
import { docLink, ghProvider, providerFor, type PrProvider, runCmd, type Runner } from "./pr.ts";
import { fakeHost, HERO_ID, PILOT, sh, team } from "./test-team.ts";

// Ported from an earlier bridge cape's --ensure-pr tests. Every remote here is a temp bare repo, and az and gh
// are fakes (test-team.ts): no real PR is ever looked up or made.

const ADO = "example-org@vs-ssh.visualstudio.com:v3/example-org/example-project/nosedive";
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
		branch: "nosedive/pilot/other-pilot",
		target: "main",
		subjects: ["jump(abcdef.chat.bridge.dev-workflow): picked", "feat(chat.bridge.dev-workflow): threads", "feat(state.bridge.dev-workflow): the state ref", "feat(d31246.chat.bridge.dev-workflow): Esc undoes", "fix the readme"],
		shortstat: " 3 files changed, 10 insertions(+), 2 deletions(-)\n",
		dirstat: "  66.6% capes/bridge/src/\n  33.3% kb/\n",
	});
	assert.equal(c.title, "nosedive/pilot/other-pilot: chat, state");
	assert.match(c.body, /^Changes on `nosedive\/pilot\/other-pilot` not yet on `main` \(3 files changed, 10 insertions\(\+\), 2 deletions\(-\)\), by feat:/);
	assert.match(c.body, /\n## dev-workflow\n\n### bridge\n\n#### chat\n- threads\n- Esc undoes\n\n#### state\n- the state ref\n\n## Other\n- fix the readme\n/, "nested headings by the name's chain, each feat's own commits under it, Other last");
	assert.match(c.body, /Where: `capes\/bridge\/src\/` 66\.6%, `kb\/` 33\.3% of the files changed\./);
	assert.ok(!c.body.includes(OVERVIEW_OPEN), "no overview, no markers");
	const g = compose({ branch: "b", target: "main", subjects: ["feat(chat.bridge.dev-workflow): threads"], shortstat: "", dirstat: "", gists: { "chat.bridge.dev-workflow": `A chat with the pilot ${"and more ".repeat(30)}` } });
	const line = g.body.split("\n")[g.body.split("\n").indexOf("#### chat") + 1]!;
	assert.match(line, /^A chat with the pilot and more .*…$/, "the feat's gist, clipped, before its commits");
	assert.equal(g.body.split("\n")[g.body.split("\n").indexOf("#### chat") + 2], "- threads");
	assert.ok(line.length < 200, `${line.length} < 200`);
	assert.ok(!c.body.includes("picked"), "nosedive's records are left out");
	assert.ok(!/draft/i.test(c.title + c.body), "never says draft");
});

test("compose says when there's nothing to merge, and keeps a long description under the cap", () => {
	const empty = compose({ branch: "nosedive/pilot/p", target: "main", subjects: [], shortstat: "", dirstat: "" });
	assert.equal(empty.title, "nosedive/pilot/p: no changes from main");
	assert.match(empty.body, /Nothing to merge/);
	const many = Array.from({ length: 400 }, (_, i) => `feat(f${i % 60}.x): change number ${i} with a fairly long line of text to fill it up`);
	const big = compose({ branch: "nosedive/pilot/p", target: "main", subjects: many, shortstat: "", dirstat: "", limit: ADO_LIMIT });
	assert.ok(big.body.length <= BODY_MAX, `${big.body.length} <= ${BODY_MAX}`);
	assert.equal(big.truncated, 0, "commit lines go first: no feat is cut");
	assert.ok(big.trimmed!.lines > 0, "commit lines were trimmed");
	assert.match(big.body, new RegExp(`\\nTrimmed to keep the description under ${ADO_LIMIT} characters: ${big.trimmed!.lines} commit lines\\.\\n`));
	assert.equal(big.body.split("\n").filter((l) => /^### f\d+$/.test(l)).length, 60, "every feat's heading is kept");
	assert.ok(big.body.includes("### f0\n- change number 0 "), "the first feats keep their lines, the last lose them");
	assert.ok(big.body.includes("### f59\n\n"));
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
		assert.equal(r.url, "https://dev.azure.com/example-org/example-project/_git/nosedive/pullrequest/41");
		const create = host.calls.find((c) => c[3] === "create")!;
		assert.deepEqual(create.slice(0, 15), ["az", "repos", "pr", "create", "--organization", "https://dev.azure.com/example-org", "--project", "example-project", "--repository", "nosedive", "--source-branch", BRANCH, "--target-branch", "main", "--title"]);
		assert.deepEqual(create.slice(-4), ["--draft", "true", "-o", "json"], "a draft");
		assert.ok(!create.some((a) => /^--(squash|merge-strategy|auto-complete)$/.test(a)), "no merge strategy forced: the trunk's branch policy decides it (rebase and fast-forward only, on a hero whose trunk refuses direct pushes)");
		assert.equal(host.prs[0]!.title, `${BRANCH}: chat, state`);
		assert.match(host.prs[0]!.body, /#### chat\n- a chat\n/);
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
		const edit = host.calls.find((c) => c.includes("PATCH"))!;
		assert.deepEqual(edit, ["gh", "api", "-X", "PATCH", "repos/o/hero/pulls/7", "--input", "-", "--silent"]);
		assert.ok(!host.calls.some((c) => c[1] === "pr" && c[2] === "edit"), "never gh pr edit");
		assert.equal(host.prs[0]!.title, `${BRANCH}: chat, state, approvals`);
		assert.match(host.prs[0]!.body, /#### approvals\n- approve on the page\n/);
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
		// The other pilot's branch holds the bridge; the teammate branched from it (the trunk lacks it) and added one commit.
		sh(a.main, "push", "-q", "origin", "bridge:refs/heads/nosedive/pilot/other-pilot");
		sh(a.main, "push", "-q", "origin", `--delete`, BRANCH);
		writeFileSync(join(a.main, "mine.txt"), "mine");
		sh(a.main, "add", ".");
		sh(a.main, "commit", "-q", "-m", "feat(pilots): add test-pilot's pilot doc");
		sh(a.main, "push", "-q", "origin", `bridge:${BRANCH}`);
		const host = fakeHost();
		for (const dryRun of [true, false]) {
			const r = await ensurePr({ main: a.main, branch: BRANCH, provider: prov(ADO, host.run), dryRun });
			assert.equal(r.action, "refused", `dryRun ${dryRun}`);
			assert.match(r.hint!, /5 of nosedive\/pilot\/test-pilot's 6 commits not on main are nosedive\/pilot\/other-pilot's, whose own PR into main carries them: no PR made/);
		}
		// The same when that branch is an effort's, in either folder efforts live in.
		for (const [from, to] of [["pilot/other-pilot", "effort/alpha"], ["effort/alpha", "katy/effort/alpha"]] as const) {
			sh(a.main, "push", "-q", "origin", `bridge~1:refs/heads/nosedive/${to}`, `:refs/heads/nosedive/${from}`);
			assert.match((await ensurePr({ main: a.main, branch: BRANCH, provider: prov(ADO, host.run) })).hint!, new RegExp(`are nosedive/${to}'s`));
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
		const overview = `## What the team gets\n\nOne chat for the pilot.\n\n![flow](https://dev.azure.com/example-org/example-project/_apis/git/repositories/nosedive/pullRequests/41/attachments/ab12cd34-flow.png)\n\n${"Fewer words. ".repeat(40)}`;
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
		assert.match(host.prs[0]!.body, /#### approvals\n- approve on the page\n/);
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
		assert.match(r.hint!, new RegExp(`trimmed to keep the description under ${ADO_LIMIT} characters: \\d+ commit lines?, ${r.truncated} more feats left out`));
		assert.match(host.prs[0]!.body, new RegExp(`\\nTrimmed to keep the description under ${ADO_LIMIT} characters: \\d+ commit lines?, ${r.truncated} more feats left out\\.`));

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
		assert.match(host.prs[0]!.body, /\n## tools\n\n### bridge\n\n#### chat\nThe pilot's chat, "quoted"\n- a chat\n- the docs\n\n#### state\nThe pilot's state\n- the pilot's state\n/);
	} finally {
		t.done();
	}
});

test("compose heads feats ## to ####, deeper ones bold lead-ins on bullets, and a parent's own lines before its children", () => {
	const c = compose({
		branch: "b",
		target: "main",
		subjects: ["feat(orchestrate.bridge.dev-workflow): run the day", "feat(bridge.dev-workflow): the bridge", "feat(a.b.c.d.e.f.g): deep", "feat(d.e.f.g): mid"],
		shortstat: "",
		dirstat: "",
		gists: { "c.d.e.f.g": "unused: c has no commits" , "d.e.f.g": "the d feat" },
	});
	assert.match(c.body, /\n## dev-workflow\n\n### bridge\n- the bridge\n\n#### orchestrate\n- run the day\n/);
	assert.match(c.body, /\n## g\n\n### f\n\n#### e\n\n- \*\*d\*\*: the d feat\n  - mid\n  - \*\*c\*\*\n    - \*\*b\*\*\n      - \*\*a\*\*\n        - deep\n\nUpdated by/);
	assert.ok(!c.body.includes("#####"), "never below ####");
});

const FLOW = "flowchart LR\n  push --> ensure --> pr[PR described]";

test("picturesOf reads a doc's ## Diagram mermaid and ## Proof media: images, linked thumbnails, a video as a link", () => {
	const doc = [
		"---\nkind: goal\nname: x\n---\n# X\n",
		"## Spec\n\n```mermaid\ngraph TD\n  not --> this\n```\n",
		"## Diagram\n\nHow it flows:\n\n```mermaid\nflowchart LR\n  push --> ensure\n\n## not a heading, inside the fence\n```\n",
		"## Proof\n\n- ![the page](https://example.test/p.png) at abc1234\n- [![clip](https://example.test/t.png)](https://example.test/c.mp4)\n- ![a clip](https://example.test/run.webm)\n- ![local](assets/x.png)\n",
		"## Done when\n\n- ![not proof](https://example.test/n.png)\n",
	].join("\n");
	const p = picturesOf(doc);
	assert.equal(p.diagram, "flowchart LR\n  push --> ensure\n\n## not a heading, inside the fence");
	assert.deepEqual(p.proof, ["![the page](https://example.test/p.png)", "[![clip](https://example.test/t.png)](https://example.test/c.mp4)", "[▶ a clip](https://example.test/run.webm)"], "relative paths and other sections left out; a video never inline");
	assert.deepEqual(picturesOf("# Y\n\n## Diagram\n\nno block\n"), {});
});

test("compose puts each feat's diagram and proof under its heading: mermaid on GitHub, the uploaded image or a link on Azure DevOps", () => {
	const base = {
		branch: "b",
		target: "main",
		subjects: ["feat(push.bridge.dev-workflow): push then ensure", "feat(chat.bridge.dev-workflow): threads"],
		shortstat: "",
		dirstat: "",
		pictures: { "push.bridge.dev-workflow": { path: "kb/p.md", diagram: FLOW, proof: ["![run](https://example.test/run.png)"] }, "chat.bridge.dev-workflow": { path: "kb/c.md" } },
		docUrl: (path: string) => `https://example.test/blob/b/${path}`,
	};
	const gh = compose(base);
	assert.match(gh.body, /\n#### push\n- push then ensure\n\n```mermaid\nflowchart LR\n  push --> ensure --> pr\[PR described\]\n```\n\n!\[run\]\(https:\/\/example\.test\/run\.png\)\n\n#### chat\n- threads\n/);
	const linked = compose({ ...base, host: "ado" });
	assert.match(linked.body, /\n#### push\n- push then ensure\n\n\[push diagram\]\(https:\/\/example\.test\/blob\/b\/kb\/p\.md\)\n/, "no image yet: a link to the doc");
	const h = diagramHash(FLOW);
	const drawn = compose({ ...base, host: "ado", images: { [h]: "https://dev.azure.com/o/p/_apis/git/repositories/r/pullRequests/41/attachments/x.png" } });
	assert.match(drawn.body, new RegExp(`\\n#### push\\n- push then ensure\\n\\n!\\[push diagram d-${h}\\]\\(https://dev\\.azure\\.com/o/p/_apis/git/repositories/r/pullRequests/41/attachments/x\\.png\\)\\n`));
	assert.ok(!drawn.body.includes("```mermaid"), "Azure DevOps gets no mermaid it can't render");
	assert.deepEqual(diagramImages(drawn.body), { [h]: "https://dev.azure.com/o/p/_apis/git/repositories/r/pullRequests/41/attachments/x.png" });
});

test("compose trims over the cap in order: commit lines, then gists, then diagrams and proof become links; headings stay", () => {
	const names = Array.from({ length: 12 }, (_, i) => `f${i}.bridge.dev-workflow`);
	const subjects = names.flatMap((n, i) => Array.from({ length: 4 }, (_, j) => `feat(${n}): commit ${j} of feat ${i}, said at some length so the lines add up`));
	const gists = Object.fromEntries(names.map((n, i) => [n, `The gist of feat ${i}, which says what it is for in a sentence of moderate length.`]));
	const big = `flowchart TD\n${Array.from({ length: 10 }, (_, k) => `  n${k}[a box with a label] --> n${k + 1}[another box with a label]`).join("\n")}`;
	const pictures = Object.fromEntries(names.map((n) => [n, { path: `kb/${n}.md`, diagram: big, proof: ["![proof](https://example.test/a-proof-image-with-a-long-name.png)"] }]));
	const o = { branch: "b", target: "main", subjects, shortstat: "", dirstat: "", gists, pictures, docUrl: (p: string) => `https://example.test/${p}`, limit: ADO_LIMIT };
	const c = compose(o);
	assert.ok(c.body.length <= BODY_MAX, `${c.body.length} <= ${BODY_MAX}`);
	assert.equal(c.truncated, 0);
	assert.equal(c.trimmed!.lines, 48, "every commit line went first");
	assert.equal(c.trimmed!.gists, 12, "then every gist");
	assert.ok(c.trimmed!.diagrams > 0 && c.trimmed!.diagrams < 12, "then diagrams, from the end, until it fit");
	assert.equal(c.trimmed!.proofs, 0, "proof stays while diagrams can go");
	assert.equal(c.body.split("\n").filter((l) => /^#### f\d+$/.test(l)).length, 12, "every heading stays");
	assert.ok(c.body.includes("#### f0\n\n```mermaid\n"), "the first feats keep their diagrams");
	assert.ok(c.body.includes("#### f11\n\n[f11 diagram](https://example.test/kb/f11.bridge.dev-workflow.md)\n"), "the last ones link to their docs");
	assert.match(c.body, new RegExp(`\\nTrimmed to keep the description under ${ADO_LIMIT} characters: 48 commit lines, 12 gists, ${c.trimmed!.diagrams} diagrams as links\\.\\n`));
	// A little room: only some commit lines go, the gists and diagrams stay.
	const small = compose({ ...o, subjects: subjects.slice(0, 16), pictures: {}, gists });
	assert.ok(small.body.length <= BODY_MAX);
	assert.equal(small.trimmed, undefined, "fits: nothing trimmed");
});

/** A fake Azure DevOps attachments endpoint: records each upload, answers its URL. */
function fakeFetch() {
	const uploads: string[] = [];
	const f = (async (url: string | URL) => {
		const u = String(url).replace(/\?.*$/, "");
		uploads.push(u);
		return new Response(JSON.stringify({ url: u }), { status: 201, headers: { "content-type": "application/json" } });
	}) as typeof fetch;
	return { fetch: f, uploads };
}

/** Commits a feat doc with a diagram (and an overview's feat) to the hero branch and pushes it. */
function withDiagram(a: { main: string }, doc = `---\nkind: goal\nid: 9\nname: chat.bridge.dev-workflow\ngist: The pilot's chat\n---\n# Chat\n\n## Diagram\n\n\`\`\`mermaid\n${FLOW}\n\`\`\`\n`) {
	sh(a.main, "switch", "-q", "bridge");
	mkdirSync(join(a.main, "kb"), { recursive: true });
	writeFileSync(join(a.main, "kb", "chat.md"), doc);
	sh(a.main, "add", ".");
	sh(a.main, "commit", "-q", "-m", "feat(chat.bridge.dev-workflow): its diagram");
	sh(a.main, "push", "-q", "origin", `bridge:${BRANCH}`);
}

test("katy:pr --ensure on GitHub carries a feat doc's ## Diagram as mermaid under its heading", async () => {
	const { t, a } = hero();
	try {
		withDiagram(a);
		const host = fakeHost();
		const r = await ensurePr({ main: a.main, branch: BRANCH, provider: prov(GH, host.run), renderer: async () => assert.fail("GitHub renders mermaid itself") });
		assert.equal(r.action, "created");
		assert.match(host.prs[0]!.body, new RegExp(`\\n#### chat\\nThe pilot's chat\\n- a chat\\n- its diagram\\n\\n\`\`\`mermaid\\n${FLOW.replace(/[[\]]/g, "\\$&")}\\n\`\`\`\\n`));
	} finally {
		t.done();
	}
});

test("katy:pr --ensure on Azure DevOps draws each diagram once, uploads it to the PR, and reuses it on every rerun", async () => {
	const { t, a } = hero();
	try {
		withDiagram(a);
		const host = fakeHost();
		const net = fakeFetch();
		const drawn: string[] = [];
		const renderer = async (source: string) => (drawn.push(source), { ok: true as const, bytes: Buffer.from(`png of ${source}`) });
		const provider = providerFor(ADO, { run: host.run, fetch: net.fetch }).provider!;
		const overview = `## What you get\n\n\`\`\`mermaid\nsequenceDiagram\n  pilot->>katy: push\n\`\`\``;
		const r = await ensurePr({ main: a.main, branch: BRANCH, provider, renderer, overview });
		assert.equal(r.action, "created");
		assert.equal(r.hint, undefined);
		assert.deepEqual(drawn, [FLOW, "sequenceDiagram\n  pilot->>katy: push"], "the feat's diagram and the overview's");
		assert.equal(net.uploads.length, 2);
		assert.ok(net.uploads.every((u) => u.includes("/pullRequests/41/attachments/")), "uploaded to the PR just made");
		const body = host.prs[0]!.body;
		assert.ok(!body.includes("```mermaid"), "no mermaid left for Azure DevOps");
		assert.match(body, new RegExp(`\\n#### chat\\nThe pilot's chat\\n- a chat\\n- its diagram\\n\\n!\\[chat diagram d-${diagramHash(FLOW)}\\]\\(https://dev\\.azure\\.com/example-org/example-project/_apis/git/repositories/nosedive/pullRequests/41/attachments/[0-9a-f]{8}-diagram-${diagramHash(FLOW)}\\.png\\)\\n`));
		assert.match(overviewOf(body)!, /^## What you get\n\n!\[diagram d-[0-9a-f]{8}\]\(https:\/\/dev\.azure\.com\/.*\.png\)$/);
		assert.deepEqual(host.calls.filter((c) => c[3] === "create" || c[3] === "update").map((c) => c[3]), ["create", "update"], "made with links, then set with the images");

		const again = await ensurePr({ main: a.main, branch: BRANCH, provider, renderer });
		assert.equal(again.action, "unchanged");
		assert.equal(drawn.length, 2, "found again by hash: nothing drawn or uploaded");
		assert.equal(net.uploads.length, 2);
	} finally {
		t.done();
	}
});

test("katy:pr --ensure on Azure DevOps without mermaid-cli links each diagram to its doc and says how to get images", async () => {
	const { t, a } = hero();
	try {
		withDiagram(a);
		const host = fakeHost();
		const renderer = mmdcRenderer({ run: async () => ({ code: "ENOENT", stdout: "", stderr: "" }) });
		const r = await ensurePr({ main: a.main, branch: BRANCH, provider: prov(ADO, host.run), renderer });
		assert.equal(r.action, "created");
		assert.equal(r.hint, MMDC_MISSING);
		assert.match(host.prs[0]!.body, /\n\[chat diagram\]\(https:\/\/dev\.azure\.com\/example-org\/example-project\/_git\/nosedive\?path=%2Fkb%2Fchat\.md&version=GBnosedive%2Fpilot%2Ftest-pilot\)\n/);
		const dry = await ensurePr({ main: a.main, branch: BRANCH, provider: prov(ADO, host.run), dryRun: true, renderer: async () => assert.fail("a dry run draws nothing") });
		assert.equal(dry.action, "unchanged");
	} finally {
		t.done();
	}
});

test("katy:pr --ensure on Azure DevOps draws only the diagrams that survive the cap: one trimmed to a link is never drawn, on any run", async () => {
	const feats: [string, string][] = Array.from({ length: 10 }, (_, i) => [`f${i}.bridge.dev-workflow`, `change ${i}`]);
	const { t, a } = hero(feats);
	try {
		sh(a.main, "switch", "-q", "bridge");
		mkdirSync(join(a.main, "kb"), { recursive: true });
		const big = (i: number) => `flowchart TD\n${Array.from({ length: 14 }, (_, k) => `  n${k}[feat ${i} box ${k} with a label] --> n${k + 1}[the next box]`).join("\n")}`;
		feats.forEach(([name], i) => writeFileSync(join(a.main, "kb", `f${i}.md`), `---\nkind: goal\nid: ${i}\nname: ${name}\n---\n# F\n\n## Diagram\n\n\`\`\`mermaid\n${big(i)}\n\`\`\`\n`));
		sh(a.main, "add", ".");
		sh(a.main, "commit", "-q", "-m", "feat(f0.bridge.dev-workflow): the docs");
		sh(a.main, "push", "-q", "origin", `bridge:${BRANCH}`);
		const host = fakeHost();
		const net = fakeFetch();
		const drawn: string[] = [];
		const renderer = async (source: string) => (drawn.push(source), { ok: true as const, bytes: Buffer.from(source) });
		const provider = providerFor(ADO, { run: host.run, fetch: net.fetch }).provider!;
		const overview = `## Why\n\n${"Words the pilot reads first. ".repeat(64)}`;
		const r = await ensurePr({ main: a.main, branch: BRANCH, provider, renderer, overview });
		assert.equal(r.action, "created");
		const body = host.prs[0]!.body;
		assert.ok(body.length <= BODY_MAX, `${body.length} <= ${BODY_MAX}`);
		const images = Object.keys(diagramImages(body));
		const links = (body.match(/\n\[f\d+ diagram\]\(/g) ?? []).length;
		assert.ok(images.length > 0 && links > 0, `some drawn (${images.length}), some trimmed to links (${links})`);
		assert.deepEqual(drawn.map(diagramHash).sort(), images.sort(), "drawn: exactly the ones shown as images");
		assert.equal(net.uploads.length, images.length);
		const again = await ensurePr({ main: a.main, branch: BRANCH, provider, renderer });
		assert.equal(again.action, "unchanged");
		assert.equal(drawn.length, images.length, "a rerun draws nothing: not the reused, not the trimmed");
	} finally {
		t.done();
	}
});

test("the overview is read only from the top of the description: markers in a commit subject neither fake one nor hide text", async () => {
	assert.equal(overviewOf("Changes on `b`, by feat:\n\n#### x\n- <!-- overview -->fake<!-- /overview -->\n"), null);
	const c = compose({ branch: "b", target: "main", subjects: ["feat(x.y): keep <!-- overview -->fake<!-- /overview --> out"], shortstat: "", dirstat: "" });
	assert.ok(!c.body.includes("<!--"), "no HTML comment opener from a subject");
	assert.match(c.body, /- keep &lt;!-- overview -->fake&lt;!-- \/overview --> out\n/);
	assert.equal(overviewOf(c.body), null);
	const { t, a } = hero([["chat.bridge.dev-workflow", "<!-- overview -->sneaky<!-- /overview -->"]]);
	try {
		const host = fakeHost();
		await ensurePr({ main: a.main, branch: BRANCH, provider: prov(GH, host.run) });
		assert.equal((await ensurePr({ main: a.main, branch: BRANCH, provider: prov(GH, host.run) })).action, "unchanged");
		assert.ok(host.prs[0]!.body.startsWith("Changes on"), "no overview taken from a subject");
	} finally {
		t.done();
	}
});

const ROOT = "efforts/devex/01a2675c-0000-7000-8000-000000000001.md";
const REPO_ID = "01a1eade-0000-7000-8000-000000000002";
const GH_PR = "https://github.com/o/tool/pull/12";
const GH_DRAFT = "https://github.com/o/tool/pull/13";
const ADO_PR = "https://dev.azure.com/example-org/example-project/_git/app/pullrequest/77";

/** A PR of an earlier iteration: never counted in the current one's description. */
const OLD_PR = "https://github.com/o/tool/pull/5";

/**
 * An effort root with a gist, and optionally a `## Goals` body and work PRs (katy#340): iteration 2, the current one,
 * lists two GitHub PRs (one quoted) and an Azure DevOps one; iteration 1, merged, lists an older PR. Its scopes keep
 * per-repo settings only.
 */
function rootDoc(o: { goals?: boolean; prs?: boolean } = {}) {
	const scopes = o.prs ? `scopes:\n  - ${REPO_ID}:\n      work-branch: work/devex\n  - no-prs-here: {}\n` : "";
	const its = o.prs ? `  current-iteration: 2\n  iterations:\n    - n: 2\n      hero-pr: null\n      work-prs:\n        - ${GH_PR}\n        - "${GH_DRAFT}"\n        - ${ADO_PR}\n    - n: 1\n      hero-pr: null\n      state: merged\n      closed: 2026-12-01\n      work-prs: [${OLD_PR}]\n` : "";
	const goals = o.goals ? "\n## Goals\n\n- [Faster proof](../../kb/01a2-proof.md): proof in one step\n  - [Preview](../../kb/01a2-preview.md): a preview per PR\n- Fewer prompts <!-- not hidden -->\n" : "";
	return `---\nkind: katy:effort\nid: 01a2675c-0000-7000-8000-000000000001\nname: devex\ngist: "Smoother day-to-day work"\n${scopes}meta:\n  pilot: ${PILOT}\n  branch: ${BRANCH}\n${its}---\n\n# Devex\n${goals}`;
}

/** A fake gh and az for work PR states: GitHub answers, Azure DevOps fails as a logged-out az does. */
const states: Runner = async (cmd, args) => {
	if (cmd === "gh" && args[2] === GH_PR) return { code: 0, stdout: JSON.stringify({ state: "MERGED", isDraft: false, mergedAt: "2026-12-01T00:00:00Z" }), stderr: "" };
	if (cmd === "gh" && args[2] === GH_DRAFT) return { code: 0, stdout: JSON.stringify({ state: "OPEN", isDraft: true, mergedAt: null }), stderr: "" };
	return { code: 1, stdout: "", stderr: "ERROR: Please run 'az login' to setup account." };
};

test("the current iteration's work-prs, grouped by the repo each URL names: an earlier iteration's and scopes' prs: never read", () => {
	assert.deepEqual(currentWorkPrs(rootDoc({ prs: true })), [GH_PR, GH_DRAFT, ADO_PR], "block list, a quoted URL unquoted");
	assert.deepEqual(workPrGroups(currentWorkPrs(rootDoc({ prs: true }))), [
		{ key: "github github.com/o/tool", repo: "tool", prs: [GH_PR, GH_DRAFT], asked: new Map([[GH_PR, GH_PR], [GH_DRAFT, GH_DRAFT]]) },
		{ key: "ado example-org/example-project/app", repo: "app", prs: [ADO_PR], asked: new Map([[ADO_PR, ADO_PR]]) },
	]);
	const flow = `---\nkind: katy:effort\nmeta:\n  current-iteration: 1\n  iterations:\n    - n: 1\n      work-prs: [${GH_PR}, "${ADO_PR}"]\n---\n`;
	assert.deepEqual(currentWorkPrs(flow), [GH_PR, ADO_PR], "a flow list");
	const legacy = `---\nkind: katy:effort\nscopes:\n  - a:\n      prs: [${GH_PR}]\nmeta:\n  current-iteration: 1\n  iterations:\n    - n: 1\n      hero-pr: null\n---\n`;
	assert.deepEqual(currentWorkPrs(legacy), [], "scopes' prs: are not read");
	assert.deepEqual(currentWorkPrs("---\nkind: x\nmeta: {}\n---\n"), []);
});

test("prStates asks every host in parallel and gives up after the timeout: the link goes alone", async () => {
	const hang: Runner = (cmd, args) => (args[2] === GH_DRAFT ? new Promise(() => {}) : states(cmd, args));
	const s = await prStates([GH_PR, GH_DRAFT, ADO_PR, "https://example.test/pr/1"], hang, 50);
	assert.deepEqual([GH_PR, GH_DRAFT, ADO_PR, "https://example.test/pr/1"].map((u) => [u, s.has(u), s.get(u)]), [[GH_PR, true, "merged"], [GH_DRAFT, true, undefined], [ADO_PR, true, undefined], ["https://example.test/pr/1", true, undefined]]);
	const asked: string[][] = [];
	await prStateOf(ADO_PR, async (cmd, args) => (asked.push([cmd, ...args]), { code: 0, stdout: '{"status":"active","isDraft":false}', stderr: "" }));
	assert.deepEqual(asked[0]!.slice(0, 8), ["az", "repos", "pr", "show", "--organization", "https://dev.azure.com/example-org", "--id", "77"]);
	assert.equal(await prStateOf(ADO_PR, async () => ({ code: 0, stdout: '{"status":"completed"}', stderr: "" })), "merged");
	assert.equal(await prStateOf(GH_PR, async () => assert.fail("never asked") as never).catch(() => "threw"), undefined, "a runner that throws is a plain link");
});

/** A repo doc's front matter: its name, its url and its remotes (each a remote's name and URL). */
const repoDoc = (id: string, name: string, url: string, remotes: Record<string, string> = {}) =>
	`---\nkind: repo\nid: ${id}\nname: ${name}\nmeta:\n  url: ${url}\n  trunk: main\n${Object.keys(remotes).length ? `  remotes:\n${Object.entries(remotes).map(([k, v]) => `    ${k}: ${v}\n`).join("")}` : ""}---\n`;

/** Commits the effort root (and the repo docs, by default the scope's own, `tool`) to the hero branch and pushes it. */
function withRoot(a: { main: string }, doc: string, repos: Record<string, string> = { [REPO_ID]: repoDoc(REPO_ID, "tool", "https://github.com/o/tool") }) {
	sh(a.main, "switch", "-q", "bridge");
	mkdirSync(join(a.main, "efforts", "devex"), { recursive: true });
	mkdirSync(join(a.main, ".nosedive", "repos"), { recursive: true });
	writeFileSync(join(a.main, ROOT), doc);
	for (const [id, text] of Object.entries(repos)) writeFileSync(join(a.main, ".nosedive", "repos", `${id}.md`), text);
	sh(a.main, "add", ".");
	sh(a.main, "commit", "-q", "-m", "feat(devex): its root");
	sh(a.main, "push", "-q", "origin", `bridge:${BRANCH}`);
}

test("compose caps a GitHub description at GitHub's limit, Azure DevOps's at its own", () => {
	const many = Array.from({ length: 400 }, (_, i) => `feat(f${i % 60}.x): change number ${i} with a fairly long line of text to fill it up`);
	const gh = compose({ branch: "b", target: "main", subjects: many, shortstat: "", dirstat: "" });
	assert.ok(gh.body.length > BODY_MAX && gh.body.length <= GITHUB_BODY_MAX, `${gh.body.length}`);
	assert.equal(gh.trimmed, undefined, "nothing trimmed on GitHub");
	const ado = compose({ branch: "b", target: "main", subjects: many, shortstat: "", dirstat: "", host: "ado" });
	assert.ok(ado.body.length <= BODY_MAX);
	assert.match(ado.body, new RegExp(`Trimmed to keep the description under ${ADO_LIMIT} characters`));
});

test("work PRs: https only, nothing that breaks a link, each once; repo names escaped in their count line", () => {
	assert.deepEqual(
		workPrGroups(["http://github.com/o/a/pull/1", "https://github.com/o/a/pull/2)x", "https://github.com/o/a/pull/<3>", "https://github.com/o/a/pull/[4]", "https://github.com/o/a/pull/5", "https://github.com/o/a/pull/5", "https://example.test/x/y/pull/6", "https://github.com:bad/o/r/pull/1", "https://github.com/o/a/pull/7/"], { ...process.env, KATY_GH_HOSTS: "" }),
		[
			{ key: "github github.com/o/a", repo: "a", prs: ["https://github.com/o/a/pull/5", "https://github.com/o/a/pull/7/"], asked: new Map([["https://github.com/o/a/pull/5", "https://github.com/o/a/pull/5"], ["https://github.com/o/a/pull/7/", "https://github.com/o/a/pull/7"]]) },
			{ key: "other example.test", repo: "example.test", prs: ["https://example.test/x/y/pull/6"], asked: new Map() },
			{ key: "other github.com", repo: "github.com", prs: ["https://github.com:bad/o/r/pull/1"], asked: new Map() },
		],
		"a host parsePrUrl doesn't read, or a URL new URL refuses, is grouped by its host as written, never thrown on and never asked about; a readable one is asked by its canonical URL",
	);
	const body = effortDescription("# X\n", { root: ROOT, link: () => null, scopes: [{ repo: "a_b*[c]<d>", links: [{ url: GH_PR }] }] });
	assert.equal(body, "# X\n\n**a\\_b\\*\\[c\\]\\<d\\>**: 1 PR");
});

test("prStates asks at most 6 at a time and 40 in all, and passes the timeout to the CLI", async () => {
	let now = 0;
	let peak = 0;
	const timeouts: (number | undefined)[] = [];
	const slow: Runner = async (_cmd, args, opts) => {
		if (args[0] === "api") return { code: 1, stdout: "", stderr: "GraphQL refused" };
		timeouts.push(opts?.timeoutMs);
		peak = Math.max(peak, ++now);
		await new Promise((r) => setTimeout(r, 5));
		now--;
		return { code: 0, stdout: '{"state":"OPEN","isDraft":false}', stderr: "" };
	};
	const urls = Array.from({ length: 50 }, (_, i) => `https://github.com/o/tool/pull/${i + 1}`);
	const s = await prStates(urls, slow, 1234);
	assert.equal(peak, STATE_CONCURRENCY);
	assert.equal(timeouts.length, STATE_LOOKUPS);
	assert.ok(timeouts.every((t) => t === 1234));
	assert.equal(s.get(urls[0]!), "open");
	assert.equal(s.get(urls[49]!), undefined, "past the cap: a link alone");
});

test("katy:pr --ensure on GitHub hands gh the body on stdin (--body-file -), never on argv", async () => {
	const { t, a } = hero();
	try {
		const inputs: (string | undefined)[] = [];
		const host = fakeHost();
		const run: Runner = (cmd, args, opts) => (inputs.push(opts?.input), host.run(cmd, args, opts));
		const r = await ensurePr({ main: a.main, branch: BRANCH, provider: prov(GH, run) });
		assert.equal(r.action, "created");
		const create = host.calls.find((c) => c[2] === "create")!;
		assert.deepEqual(create.slice(-3), ["--body-file", "-", "--draft"]);
		assert.ok(!create.includes(host.prs[0]!.body), "the body is not an argument");
		assert.ok(inputs.includes(host.prs[0]!.body) && host.prs[0]!.body.length > 0, "it went to stdin");
		// The update of an open PR goes the same way, as JSON to gh api's --input -.
		const u = await ensurePr({ main: a.main, branch: BRANCH, overview: "Read me first.", provider: prov(GH, run) });
		assert.equal(u.action, "updated");
		const edit = host.calls.find((c) => c.includes("PATCH"))!;
		assert.deepEqual(edit.slice(-2), ["-", "--silent"]);
		assert.ok(!edit.includes(host.prs[0]!.body) && host.prs[0]!.body.includes("Read me first."), "the new body is not an argument");
		assert.deepEqual(JSON.parse(inputs.at(-1)!), { title: host.prs[0]!.title, body: host.prs[0]!.body }, "it went to stdin");
	} finally {
		t.done();
	}
});

test("the fake gh refuses a PR body on argv, as katy must never pass one, and gh pr edit, as GitHub now does", async () => {
	const host = fakeHost([{ id: "41", title: "t", body: "old", draft: true, branch: "b", target: "main", state: "open" }]);
	const argv = await host.run("gh", ["api", "-X", "PATCH", "repos/o/hero/pulls/41", "-f", "title=t", "-f", "body=new"]);
	assert.notEqual(argv.code, 0);
	const edit = await host.run("gh", ["pr", "edit", "41", "--repo", "o/hero", "--title", "t", "--body-file", "-"], { input: "new" });
	assert.match(edit.stderr, /Projects \(classic\)/);
	assert.equal(host.prs[0]!.body, "old");
	const stdin = await host.run("gh", ["api", "-X", "PATCH", "repos/o/hero/pulls/41", "--input", "-"], { input: JSON.stringify({ title: "t2", body: "new" }) });
	assert.deepEqual([stdin.code, host.prs[0]!.title, host.prs[0]!.body], [0, "t2", "new"]);
});

test("ghProvider updates a PR through the REST API, with --hostname for a GitHub Enterprise origin, and keeps gh's hint on failure", async () => {
	const seen: { args: string[]; input?: string }[] = [];
	const ok: Runner = async (_cmd, args, opts) => (seen.push({ args, ...(opts?.input !== undefined ? { input: opts.input } : {}) }), { code: 0, stdout: "", stderr: "" });
	const ghe = ghProvider({ host: "github", owner: "o", repo: "hero", hostname: "git.example.test" }, ok);
	assert.deepEqual(await ghe.update("9", "a title", "a body"), { ok: true, id: "9" });
	assert.deepEqual(seen[0]!.args, ["api", "--hostname", "git.example.test", "-X", "PATCH", "repos/o/hero/pulls/9", "--input", "-", "--silent"]);
	assert.deepEqual(JSON.parse(seen[0]!.input!), { title: "a title", body: "a body" });
	const no: Runner = async () => ({ code: 1, stdout: "", stderr: "gh: Validation Failed (HTTP 422)" });
	const r = await ghProvider({ host: "github", owner: "o", repo: "hero" }, no).update("9", "t", "b");
	assert.deepEqual(r, { ok: false, hint: "gh couldn't update PR 9: gh: Validation Failed (HTTP 422)" });
});

test("runCmd writes input to the CLI's stdin", async () => {
	const r = await runCmd(process.execPath, ["-e", "process.stdin.pipe(process.stdout)"], { input: "a body\nof two lines" });
	assert.deepEqual([r.code, r.stdout], [0, "a body\nof two lines"]);
	const none = await runCmd(process.execPath, ["-e", "process.stdin.pipe(process.stdout)"], { timeoutMs: 3000 });
	assert.deepEqual([none.code, none.stdout], [0, ""], "no input: stdin is closed, never left waiting");
});

test("prStates gives up on them all after the overall deadline: what's unresolved is a link alone", async () => {
	const slow: Runner = async (_cmd, args) => {
		if (args[0] === "api") return { code: 1, stdout: "", stderr: "GraphQL refused" };
		await new Promise((r) => setTimeout(r, 50));
		return { code: 0, stdout: '{"state":"OPEN","isDraft":false}', stderr: "" };
	};
	const urls = Array.from({ length: 40 }, (_, i) => `https://github.com/o/tool/pull/${i + 1}`);
	const t0 = Date.now();
	const s = await prStates(urls, slow, 1000, 80);
	assert.ok(Date.now() - t0 < 200, `${Date.now() - t0} ms`);
	assert.equal(s.get(urls[0]!), "open", "the first round answered");
	assert.equal(s.get(urls[39]!), undefined, "the last never asked");
	assert.equal(STATE_DEADLINE_MS, 30_000);
});

/** A synthetic iteration's work PRs: 15 in each of 7 repos (the hero's own among them), on GitHub and Azure DevOps. */
const SCOPES = [
	{ key: REPO_ID, base: "https://github.com/o/tool/pull/" },
	{ key: HERO_ID, base: "https://github.com/o/hero/pull/" },
	{ key: "web", base: "https://dev.azure.com/example-org/example-project/_git/web/pullrequest/" },
	{ key: "api", base: "https://dev.azure.com/example-org/example-project/_git/api/pullrequest/" },
	{ key: "infra", base: "https://dev.azure.com/example-org/example-project/_git/infra/pullrequest/" },
	{ key: "docs", base: "https://github.com/o/docs/pull/" },
	{ key: "mobile", base: "https://dev.azure.com/example-org/example-project/_git/mobile/pullrequest/" },
];
const MANY = SCOPES.map((s, k) => ({ key: s.key, prs: Array.from({ length: 15 }, (_, i) => `${s.base}${100 * (k + 1) + i}`) }));
/** Each PR's state on its host: per repo one open, one draft, the rest merged. */
const MANY_STATE = new Map(MANY.flatMap((s) => s.prs.map((u, i) => [u, i === 3 ? "open" : i === 9 ? "draft" : "merged"] as const)));
const manyRoot = () => `---\nkind: katy:effort\nid: 01a2675c-0000-7000-8000-000000000001\nname: devex\ngist: "Smoother day-to-day work"\nmeta:\n  pilot: ${PILOT}\n  current-iteration: 1\n  iterations:\n    - n: 1\n      work-prs:\n${MANY.flatMap((s) => s.prs).map((u) => `        - ${u}\n`).join("")}---\n\n# Devex\n`;

/** A fake gh and az that know every synthetic PR: GitHub by GraphQL or one at a time, Azure DevOps by its active list or one at a time. */
function manyHosts() {
	const calls: string[][] = [];
	const run: Runner = async (cmd, args) => {
		calls.push([cmd, ...args]);
		const gh = (s: string) => ({ state: s === "merged" ? "MERGED" : "OPEN", isDraft: s === "draft", mergedAt: s === "merged" ? "2026-12-01T00:00:00Z" : null });
		if (cmd === "gh" && args[1] === "graphql") {
			const repo = args[3]!.match(/name:"([^"]+)"/)![1]!;
			const data = Object.fromEntries([...args[3]!.matchAll(/p(\d+):pullRequest/g)].map((m) => [`p${m[1]}`, gh(MANY_STATE.get(`https://github.com/o/${repo}/pull/${m[1]}`)!)]));
			return { code: 0, stdout: JSON.stringify({ data: { repository: data } }), stderr: "" };
		}
		if (cmd === "gh" && args[1] === "view") return { code: 0, stdout: JSON.stringify(gh(MANY_STATE.get(args[2]!)!)), stderr: "" };
		if (cmd === "az" && args[2] === "list") {
			const repo = args[args.indexOf("--repository") + 1];
			const active = [...MANY_STATE].filter(([u, s]) => u.includes(`/_git/${repo}/`) && s !== "merged").map(([u, s]) => ({ id: Number(u.split("/").at(-1)), isDraft: s === "draft" }));
			return { code: 0, stdout: JSON.stringify(active), stderr: "" };
		}
		if (cmd === "az" && args[2] === "show") return { code: 0, stdout: '{"status":"completed","isDraft":false}', stderr: "" };
		return { code: 1, stdout: "", stderr: "unknown" };
	};
	return { run, calls };
}

test("prStates asks each repo once first, GitHub for every state and Azure DevOps for its active PRs, then the rest one by one", async () => {
	const { run, calls } = manyHosts();
	const urls = MANY.flatMap((s) => s.prs);
	const s = await prStates(urls, run, 1000);
	assert.equal(calls.filter((c) => c[2] === "graphql").length, 3, "one GraphQL query per GitHub repo");
	assert.equal(calls.filter((c) => c[3] === "list").length, 4, "one active list per Azure DevOps repo");
	assert.equal(calls.filter((c) => c[2] === "view").length, 0, "no GitHub PR asked alone");
	for (const [u, st] of MANY_STATE) if (st !== "merged" || u.startsWith("https://github.com/")) assert.equal(s.get(u), st, u);
	assert.equal(calls.filter((c) => c[3] === "show").length, STATE_LOOKUPS, "the merged Azure DevOps ones asked alone, up to the cap");
	const partial: Runner = async (cmd, args) =>
		cmd === "gh" && args[1] === "graphql" ? { code: 1, stdout: JSON.stringify({ data: { repository: { p12: { state: "MERGED", isDraft: false, mergedAt: "x" }, p13: null } } }), stderr: "Could not resolve" } : { code: 1, stdout: "", stderr: "no" };
	const p = await prStates([GH_PR, GH_DRAFT], partial, 1000);
	assert.deepEqual([p.get(GH_PR), p.get(GH_DRAFT)], ["merged", undefined], "a PR GraphQL can't find leaves the others' states");
});

test("katy:pr --ensure: a work PR katy can't read is counted, never asked about and never stops the description; a GitHub Enterprise repo doc names its line", async () => {
	const { t, a } = hero();
	const hosts = process.env.KATY_GH_HOSTS;
	process.env.KATY_GH_HOSTS = "git.example.test";
	try {
		const BAD_PORT = "https://github.com:bad/o/r/pull/1";
		const LOOSE_ADO = "https://dev.azure.com/example-org/-x/_git/app/pullrequest/9";
		const GHE = "https://git.example.test/team/svc/pull/4";
		const doc = `---\nkind: katy:effort\nid: 01a2675c-0000-7000-8000-000000000001\nname: devex\nmeta:\n  pilot: ${PILOT}\n  branch: ${BRANCH}\n  current-iteration: 1\n  iterations:\n    - n: 1\n      hero-pr: null\n      work-prs:\n        - ${GH_PR}\n        - ${BAD_PORT}\n        - ${LOOSE_ADO}\n        - ${GHE}\n---\n\n# Devex\n`;
		const SVC_ID = "01a1eade-0000-7000-8000-000000000004";
		withRoot(a, doc, { [SVC_ID]: repoDoc(SVC_ID, "Service", "https://git.example.test/team/svc", { origin: "git@git.example.test:team/svc.git" }) });
		const asked: string[] = [];
		const run: Runner = async (cmd, args) => {
			asked.push([cmd, ...args].join(" "));
			if (cmd === "gh" && args[1] === "view" && args[2] === GH_PR) return { code: 0, stdout: JSON.stringify({ state: "MERGED", isDraft: false, mergedAt: "x" }), stderr: "" };
			return { code: 1, stdout: "", stderr: "no" };
		};
		const r = await ensurePr({ main: a.main, branch: BRANCH, effort: "devex", root: ROOT, run, provider: prov(GH, fakeHost().run), dryRun: true });
		assert.equal(r.body, "# Devex\n\n**tool**: 1 merged\n\n**github.com**: 1 PR\n\n**dev.azure.com**: 1 PR\n\n**Service**: 1 PR");
		assert.ok(!asked.some((c) => c.includes(":bad") || c.includes("-x")), `a URL parsePrUrl refuses makes no CLI call: ${asked.join("; ")}`);
	} finally {
		if (hosts === undefined) delete process.env.KATY_GH_HOSTS;
		else process.env.KATY_GH_HOSTS = hosts;
		t.done();
	}
});

test("katy:pr --ensure counts the current iteration's work-prs, one line per repo (GitHub and Azure DevOps), named by the repo doc with that remote; an earlier iteration's never counted", async () => {
	const { t, a } = hero();
	try {
		const ADO_OPEN = "https://dev.azure.com/example-org/example-project/_git/app/pullrequest/78";
		const OTHER = "https://github.com/o/other/pull/9";
		const doc = `---\nkind: katy:effort\nid: 01a2675c-0000-7000-8000-000000000001\nname: devex\nscopes:\n  - ${REPO_ID}:\n      work-branch: work/devex\nmeta:\n  pilot: ${PILOT}\n  branch: ${BRANCH}\n  current-iteration: 3\n  iterations:\n    - n: 3\n      hero-pr: null\n      work-prs:\n        - ${GH_PR}\n        - ${ADO_PR}\n        - ${GH_DRAFT}\n        - ${ADO_OPEN}\n    - n: 2\n      hero-pr: null\n      state: merged\n      closed: 2026-12-10\n      work-prs:\n        - ${OLD_PR}\n        - ${OTHER}\n---\n\n# Devex\n`;
		const APP_ID = "01a1eade-0000-7000-8000-000000000003";
		withRoot(a, doc, {
			[REPO_ID]: repoDoc(REPO_ID, "Tool app", "https://github.com/o/tool", { origin: "git@github.com:o/tool.git" }),
			[APP_ID]: repoDoc(APP_ID, "App", "https://example-org.visualstudio.com/example-project/_git/app", { origin: "example-org@vs-ssh.visualstudio.com:v3/example-org/example-project/app" }),
		});
		const asked: string[] = [];
		const run: Runner = async (cmd, args) => {
			asked.push([cmd, ...args].join(" "));
			if (cmd === "gh" && args[1] === "view") return { code: 0, stdout: JSON.stringify(args[2] === GH_DRAFT ? { state: "OPEN", isDraft: true, mergedAt: null } : { state: "MERGED", isDraft: false, mergedAt: "2026-12-01T00:00:00Z" }), stderr: "" };
			if (cmd === "az" && args[2] === "list") return { code: 0, stdout: JSON.stringify([{ id: 78, isDraft: false }]), stderr: "" };
			if (cmd === "az" && args[2] === "show") return { code: 0, stdout: '{"status":"completed","isDraft":false}', stderr: "" };
			return { code: 1, stdout: "", stderr: "no" };
		};
		const r = await ensurePr({ main: a.main, branch: BRANCH, effort: "devex", root: ROOT, run, provider: prov(GH, fakeHost().run), dryRun: true });
		assert.equal(r.body, "# Devex\n\n**Tool app**: 1 merged · 1 draft\n\n**App**: 1 merged · 1 open");
		assert.ok(!asked.some((c) => c.includes("/pull/5") || c.includes("o/other") || c.includes("name:\"other\"")), "iteration 2's work PRs are never asked about");
		// A root that keeps its PRs in scopes' prs: alone (katy's old form) counts none: scopes are never read for PRs.
		const old = `---\nkind: katy:effort\nid: 01a2675c-0000-7000-8000-000000000001\nname: devex\nscopes:\n  - ${REPO_ID}:\n      prs:\n        - ${GH_PR}\nmeta:\n  pilot: ${PILOT}\n  branch: ${BRANCH}\n---\n\n# Devex\n`;
		writeFileSync(join(a.main, ROOT), old);
		sh(a.main, "commit", "-q", "-am", "feat(devex): the old form");
		sh(a.main, "push", "-q", "origin", `bridge:${BRANCH}`);
		const none = await ensurePr({ main: a.main, branch: BRANCH, effort: "devex", root: ROOT, run, provider: prov(GH, fakeHost().run), dryRun: true });
		assert.equal(none.body, "# Devex");
	} finally {
		t.done();
	}
});

test("prStates asks GraphQL for a PR number as an Int: a leading zero dropped, one too big left to the one-by-one lookups", async () => {
	const queries: string[] = [];
	const run: Runner = async (cmd, args) => {
		if (cmd === "gh" && args[1] === "graphql") {
			queries.push(args[3]!);
			return { code: 0, stdout: JSON.stringify({ data: { repository: { p123: { state: "MERGED", isDraft: false, mergedAt: "x" } } } }), stderr: "" };
		}
		return { code: 1, stdout: "", stderr: "no" };
	};
	const zero = "https://github.com/o/tool/pull/0123";
	const huge = "https://github.com/o/tool/pull/99999999999999999999";
	const s = await prStates([zero, huge], run, 1000);
	assert.equal(queries.length, 1);
	assert.ok(queries[0]!.includes("p123:pullRequest(number:123)"), queries[0]);
	assert.ok(!queries[0]!.includes("0123") && !queries[0]!.includes("9999"), queries[0]);
	assert.equal(s.get(zero), "merged");
	assert.equal(s.get(huge), undefined);
	queries.length = 0;
	await prStates([huge], run, 1000);
	assert.equal(queries.length, 0, "no query with no number GraphQL can take");
});


/** A synthetic effort root whose body links relatively, absolutely, in-page, in a fence and in a code span. */
const linkedRoot = () =>
	rootDoc({ prs: true }) +
	[
		"",
		"Smoother work, day to day.",
		"",
		"## Goals",
		"",
		"- [Faster proof](../../kb/01a2-proof.md#why): proof in one step",
		"- [Spec](/docs/spec.md \"the spec\") and [site](https://example.test/x) and [top](#goals)",
		"- ![shot](shot.png) stays, `[code](../../kb/x.md)` too",
		"- [outside](../../../elsewhere.md) stays",
		"",
		"```sh",
		"see [not a link](../../kb/x.md)",
		"```",
		"",
		"[ref]: ../../kb/01a2-ref.md",
		"",
	].join("\n");

test("katy:pr --ensure renders an effort's PR description as its root's body, links made absolute, then a count line per repo its current iteration's work PRs are in", async () => {
	const { t, a } = hero();
	try {
		withRoot(a, linkedRoot());
		const host = fakeHost();
		const r = await ensurePr({ main: a.main, branch: BRANCH, effort: "devex", root: ROOT, run: states, provider: prov(GH, host.run), dryRun: true });
		assert.equal(r.action, "would-create");
		const blob = `https://github.com/o/hero/blob/${BRANCH}`;
		const want = [
			"# Devex",
			"",
			"Smoother work, day to day.",
			"",
			"## Goals",
			"",
			`- [Faster proof](${blob}/kb/01a2-proof.md#why): proof in one step`,
			`- [Spec](${blob}/docs/spec.md "the spec") and [site](https://example.test/x) and [top](#goals)`,
			`- ![shot](${blob}/efforts/devex/shot.png?raw=true) stays, \`[code](../../kb/x.md)\` too`,
			"- [outside](../../../elsewhere.md) stays",
			"",
			"```sh",
			"see [not a link](../../kb/x.md)",
			"```",
			"",
			`[ref]: ${blob}/kb/01a2-ref.md`,
			"",
			"**tool**: 1 merged · 1 draft",
			"",
			"**app**: 1 PR",
		].join("\n");
		assert.equal(r.body, want);
		assert.deepEqual([r.length, r.cap, r.cut], [want.length, GITHUB_BODY_MAX, 0]);
		assert.equal(r.title, "Devex: iteration 2", "its current iteration titles it");
		assert.ok(!/katy:pr|Updated by|Changes on|overview -->/.test(r.body!), "no footer, no changes, no overview");
		assert.ok(!host.calls.some((c) => c.includes("create")), "a dry run creates nothing");
		// On Azure DevOps the links open the doc's page on the effort branch.
		const ado = await ensurePr({ main: a.main, branch: BRANCH, effort: "devex", root: ROOT, run: states, provider: prov(ADO, fakeHost().run), dryRun: true });
		const page = `https://dev.azure.com/example-org/example-project/_git/nosedive?path=${encodeURIComponent("/kb/01a2-proof.md")}&version=GB${encodeURIComponent(BRANCH)}#why`;
		assert.ok(ado.body!.includes(`- [Faster proof](${page}): proof`), ado.body);
		assert.ok(ado.body!.includes("- ![shot](shot.png) stays"), "Azure DevOps has no image URL to give: the image stays as written");
		assert.equal(ado.cap, BODY_MAX);
		// Made for real, the PR carries that body.
		const made = await ensurePr({ main: a.main, branch: BRANCH, effort: "devex", root: ROOT, run: states, provider: prov(GH, host.run) });
		assert.equal(made.action, "created");
		assert.equal(host.prs[0]!.body, want);
		const again = await ensurePr({ main: a.main, branch: BRANCH, effort: "devex", root: ROOT, run: states, provider: prov(GH, host.run), overview: "ignored" });
		assert.equal(again.action, "unchanged");
		assert.match(again.hint!, /--overview is left unused/);
	} finally {
		t.done();
	}
});

test("katy:pr --ensure summarises an effort root over the host's cap: whole sections while they fit, then a note linking the full root and naming the rest; never cut mid-line", async () => {
	const { t, a } = hero();
	try {
		const story = "A line of the effort's story, said at some length.\n".repeat(80);
		const long = `${rootDoc({ goals: true })}\n## State of iteration 1\n\n${story}\n## Next iteration\n\n- [ ] Bundles for dive state\n`;
		withRoot(a, long);
		const full = effortDescription(long, { root: ROOT, link: () => null });
		assert.ok(full.length > BODY_MAX && full.length < GITHUB_BODY_MAX, `${full.length}`);
		const host = fakeHost([{ id: "7", title: "old", body: "the old description", draft: true, branch: BRANCH, target: "main", state: "open" }], {});
		const r = await ensurePr({ main: a.main, branch: BRANCH, effort: "devex", root: ROOT, provider: prov(ADO, host.run) });
		assert.equal(r.action, "updated");
		const body = host.prs[0]!.body;
		assert.ok(body.length <= BODY_MAX, `${body.length}`);
		const rootUrl = `https://dev.azure.com/example-org/example-project/_git/nosedive?path=${encodeURIComponent(`/${ROOT}`)}&version=GB${encodeURIComponent(BRANCH)}`;
		assert.ok(body.startsWith("# Devex\n\n## Goals\n"), "the opening and the sections that fit are kept whole");
		assert.ok(body.includes("## Next iteration\n\n- [ ] Bundles for dive state"), "a later section that fits is kept, its checkbox as in the root");
		assert.ok(!body.includes("State of iteration 1\n"), "the section too long to fit is left out, never cut");
		assert.ok(body.endsWith(`This is a summary, to fit the host's limit: the full effort root is [${ROOT.split("/").pop()}](${rootUrl}), with "State of iteration 1" too.`), body.slice(-400));
		assert.match(r.hint!, /over the 3950-character cap: the description is a summary of it, linking the full root/);
		// GitHub's cap is its own: the same root goes whole there.
		const gh = await ensurePr({ main: a.main, branch: BRANCH, effort: "devex", root: ROOT, provider: prov(GH, fakeHost().run), dryRun: true });
		assert.deepEqual([gh.action, gh.cut], ["would-create", 0]);
		assert.ok(!gh.body!.includes("This is a summary"));
		// An opening too long for the cap keeps its paragraphs while they fit.
		const head = summariseEffort(`# Devex\n\n${"word ".repeat(500)}\n\n${"more ".repeat(500)}\n\n## Goals\n\n- one`, ["**tool**: 1 merged"], { cap: 3950, root: ROOT, rootUrl: "https://example.test/root" });
		assert.ok(head.length <= 3950, `${head.length}`);
		assert.ok(head.startsWith("# Devex\n\nword ") && !head.includes("more more"), head.slice(0, 80));
		assert.ok(head.endsWith(`[${ROOT.split("/").pop()}](https://example.test/root).\n\n**tool**: 1 merged`), head.slice(-300));
		assert.ok(head.includes("## Goals\n\n- one"), "a later section that fits is kept");
	} finally {
		t.done();
	}
});

test("katy:pr --ensure describes the changes as before when the effort root can't be read", async () => {
	const { t, a } = hero();
	try {
		const plain = await ensurePr({ main: a.main, branch: BRANCH, effort: "devex", provider: prov(GH, fakeHost().run), dryRun: true });
		const gone = await ensurePr({ main: a.main, branch: BRANCH, effort: "devex", root: "efforts/devex/missing.md", provider: prov(GH, fakeHost().run), dryRun: true });
		assert.equal(gone.body, plain.body);
		assert.match(gone.body!, /^Changes on /);
		assert.equal(gone.length, undefined, "no effort length on the changes' description");
	} finally {
		t.done();
	}
});

test("checkLength holds a description to its host's cap; absoluteLinks leaves what isn't a relative link", () => {
	assert.deepEqual(checkLength("x".repeat(BODY_MAX), "ado"), { length: BODY_MAX, cap: BODY_MAX, cut: 0 });
	assert.deepEqual(checkLength("x".repeat(BODY_MAX + 7), "ado"), { length: BODY_MAX + 7, cap: BODY_MAX, cut: 7 });
	assert.deepEqual([capOf("ado"), capOf("github")], [ADO_LIMIT - 50, GITHUB_BODY_MAX]);
	assert.equal(absoluteLinks("[a](mailto:x@example.test) [b](HTTPS://x.test) [c](//x.test/y) [d](#e)", ROOT, LINK), "[a](mailto:x@example.test) [b](HTTPS://x.test) [c](//x.test/y) [d](#e)");
	assert.equal(absoluteLinks("[a](./b%20c.md?x=1#d) [![i](i.png)](e.md)", ROOT, LINK), "[a](https://example.test/page/efforts/devex/b%20c.md#d) [![i](https://example.test/raw/efforts/devex/i.png)](https://example.test/page/efforts/devex/e.md)");
	assert.equal(absoluteLinks("~~~\n[a](b.md)\n```\n[c](d.md)\n~~~\n[e](f.md)", ROOT, LINK), "~~~\n[a](b.md)\n```\n[c](d.md)\n~~~\n[e](https://example.test/page/efforts/devex/f.md)", "a fence closes only on its own character");
	assert.equal(effortDescription("---\nkind: x\n---\n", { root: ROOT, link: LINK }), "", "a root with no body and no PRs renders nothing");
});

/** A link that says what it was asked: a page (`#fragment` kept) or a file's raw bytes, each path URL-encoded. */
const LINK = (path: string, o: { fragment?: string; raw?: boolean } = {}) => `https://example.test/${o.raw ? "raw" : "page"}/${path.split("/").map(encodeURIComponent).join("/")}${o.fragment ? `#${o.fragment}` : ""}`;
const P = "https://example.test/page/";

test("absoluteLinks takes a destination in angle brackets, spaces and all: unwrapped, resolved and URL-encoded", () => {
	assert.equal(absoluteLinks("[c](<../../kb/c.md>) and [s](<../../kb/a b.md#part> \"t\")", ROOT, LINK), `[c](${P}kb/c.md) and [s](${P}kb/a%20b.md#part "t")`);
	assert.equal(absoluteLinks("[ref]: <../../kb/a b.md>", ROOT, LINK), `[ref]: ${P}kb/a%20b.md`);
	assert.equal(absoluteLinks("[keep](<https://example.test/a b>)", ROOT, LINK), "[keep](<https://example.test/a b>)", "an absolute one stays");
});

test("absoluteLinks leaves a footnote's definition alone: only reference definitions are links", () => {
	assert.equal(absoluteLinks("Said.[^1]\n\n[^1]: ../../kb/a.md is where\n[ref]: ../../kb/b.md", ROOT, LINK), `Said.[^1]\n\n[^1]: ../../kb/a.md is where\n[ref]: ${P}kb/b.md`);
});

test("absoluteLinks reads balanced parentheses in a destination and a title in single quotes or parentheses", () => {
	assert.equal(absoluteLinks("[a](a_(b).md) [t](c.md 'one') [u](d.md (two)) [v](e.md \"three\")", ROOT, LINK), `[a](${P}efforts/devex/a_%28b%29.md) [t](${P}efforts/devex/c.md 'one') [u](${P}efforts/devex/d.md (two)) [v](${P}efforts/devex/e.md "three")`.replace(/%28/g, "(").replace(/%29/g, ")"));
	assert.equal(absoluteLinks("[x](a(b.md)", ROOT, LINK), "[x](a(b.md)", "unbalanced: no link, left as written");
});

test("absoluteLinks leaves indented code and fences inside list items as written", () => {
	const doc = [
		"- item",
		"",
		"      [code](a.md)",
		"",
		"  - nested",
		"",
		"    ```sh",
		"    see [fenced](b.md)",
		"    ```",
		"",
		"Text",
		"",
		"    [top code](c.md)",
		"",
		"- [real](d.md)",
		"  lazy [more](e.md)",
	].join("\n");
	const want = doc.replace("[real](d.md)", `[real](${P}efforts/devex/d.md)`).replace("[more](e.md)", `[more](${P}efforts/devex/e.md)`);
	assert.equal(absoluteLinks(doc, ROOT, LINK), want);
	assert.equal(absoluteLinks("Text\n    [continued](a.md)", ROOT, LINK), `Text\n    [continued](${P}efforts/devex/a.md)`, "four spaces can't start code inside a paragraph");
});

test("absoluteLinks rewrites href and src in inline HTML; images load the file's raw bytes", () => {
	assert.equal(
		absoluteLinks('<a href="../../kb/a.md#x">a</a> <img src=\'shot.png\' alt="s"> <a href="https://example.test/">b</a> ![p](p.png)', ROOT, LINK),
		`<a href="${P}kb/a.md#x">a</a> <img src="https://example.test/raw/efforts/devex/shot.png" alt="s"> <a href="https://example.test/">b</a> ![p](https://example.test/raw/efforts/devex/p.png)`,
	);
	const noRaw = (path: string, o: { raw?: boolean } = {}) => (o.raw ? null : LINK(path));
	assert.equal(absoluteLinks('![p](p.png) <img src="q.png">', ROOT, noRaw), '![p](p.png) <img src="q.png">', "a host with no image URL leaves images as written");
});

test("docLink: GitHub's image is the blob with ?raw=true; Azure DevOps links a heading with #fragment and has no image URL", () => {
	const gh = docLink({ host: "github", owner: "o", repo: "hero" }, "nosedive/effort/x");
	assert.equal(gh("kb/a b.md", { fragment: "why" }), "https://github.com/o/hero/blob/nosedive/effort/x/kb/a%20b.md#why");
	assert.equal(gh("img/s.png", { raw: true }), "https://github.com/o/hero/blob/nosedive/effort/x/img/s.png?raw=true");
	const ado = docLink({ host: "ado", org: "example-org", project: "example-project", repo: "hero" }, "nosedive/effort/x");
	assert.equal(ado("kb/a.md", { fragment: "why" }), "https://dev.azure.com/example-org/example-project/_git/hero?path=%2Fkb%2Fa.md&version=GBnosedive%2Feffort%2Fx#why");
	assert.equal(ado("img/s.png", { raw: true }), null);
});

test("katy:pr --ensure sends an effort root's mermaid as written on both hosts: no drawing or upload, its length the one checked", async () => {
	const { t, a } = hero();
	try {
		const doc = `${rootDoc()}\n\`\`\`mermaid\ngraph LR\n  A --> B\n\`\`\`\n`;
		withRoot(a, doc);
		const host = fakeHost([{ id: "7", title: "old", body: "old", draft: true, branch: BRANCH, target: "main", state: "open" }]);
		const provider = prov(ADO, host.run);
		provider.upload = async () => assert.fail("nothing uploaded for an effort root");
		const r = await ensurePr({ main: a.main, branch: BRANCH, effort: "devex", root: ROOT, provider, renderer: async () => assert.fail("nothing drawn for an effort root") });
		assert.equal(r.action, "updated");
		const want = effortDescription(doc, { root: ROOT, link: () => null });
		assert.equal(host.prs[0]!.body, want);
		assert.match(want, /```mermaid\ngraph LR\n {2}A --> B\n```$/);
		assert.equal(r.length, want.length, "the length checked is the body sent");
	} finally {
		t.done();
	}
});

test("katy:pr --ensure checks the very body it sends: diagrams that would take it over the cap are not set, and the hint says so", async () => {
	const { t, a } = hero();
	try {
		const host = fakeHost();
		const provider = prov(ADO, host.run);
		provider.upload = async (_id, name) => ({ name, url: `https://dev.azure.com/example-org/_apis/attachments/${"x".repeat(4000)}.png`, markdown: "" });
		const overview = "Read me.\n\n```mermaid\ngraph LR\n  A --> B\n```";
		const r = await ensurePr({ main: a.main, branch: BRANCH, provider, overview, renderer: async () => ({ ok: true, bytes: Buffer.from("png") }) });
		assert.equal(r.action, "created");
		assert.match(r.hint!, /its diagrams not set: the description is \d+ characters, over the 3950-character cap on Azure DevOps: cut \d+; the PR is left as it is/);
		assert.deepEqual(host.calls.filter((c) => c[3] === "create" || c[3] === "update").map((c) => c[3]), ["create"], "no update with the over-long body");
		assert.ok(host.prs[0]!.body.length <= BODY_MAX);
	} finally {
		t.done();
	}
});

test("absoluteLinks leaves href and src in a code span as written, and a label's code span may hold brackets", () => {
	assert.equal(absoluteLinks('`<a href="a.md">` and <a href="b.md">b</a>', ROOT, LINK), `\`<a href="a.md">\` and <a href="${P}efforts/devex/b.md">b</a>`);
	assert.equal(absoluteLinks("[see `x]` here](c.md) and ``[d](e.md)``", ROOT, LINK), `[see \`x]\` here](${P}efforts/devex/c.md) and \`\`[d](e.md)\`\``);
});

test("absoluteLinks loads a reference-style image's file: a definition only images use gets the raw URL", () => {
	const doc = "![shot][s] ![logo] ![pic][] [page][p] ![both][b] [both][b]\n\n[s]: shot.png\n[logo]: logo.png\n[pic]: pic.png\n[p]: page.md\n[b]: both.png";
	const want = `![shot][s] ![logo] ![pic][] [page][p] ![both][b] [both][b]\n\n[s]: https://example.test/raw/efforts/devex/shot.png\n[logo]: https://example.test/raw/efforts/devex/logo.png\n[pic]: https://example.test/raw/efforts/devex/pic.png\n[p]: ${P}efforts/devex/page.md\n[b]: ${P}efforts/devex/both.png`;
	assert.equal(absoluteLinks(doc, ROOT, LINK), want);
	const gh = docLink({ host: "github", owner: "o", repo: "hero" }, "b");
	assert.equal(absoluteLinks("![s][s]\n\n[s]: shot.png", ROOT, gh), "![s][s]\n\n[s]: https://github.com/o/hero/blob/b/efforts/devex/shot.png?raw=true");
});

test("absoluteLinks keeps a link's query: after GitHub's blob URL, after Azure DevOps's own ?path=", () => {
	const gh = docLink({ host: "github", owner: "o", repo: "hero" }, "b");
	assert.equal(absoluteLinks("[a](a.md?plain=1#L3) ![i](i.png?v=2)", ROOT, gh), "[a](https://github.com/o/hero/blob/b/efforts/devex/a.md?plain=1#L3) ![i](https://github.com/o/hero/blob/b/efforts/devex/i.png?v=2&raw=true)");
	const ado = docLink({ host: "ado", org: "example-org", project: "example-project", repo: "hero" }, "b");
	assert.equal(absoluteLinks("[a](a.md?_a=preview#x)", ROOT, ado), "[a](https://dev.azure.com/example-org/example-project/_git/hero?path=%2Fefforts%2Fdevex%2Fa.md&version=GBb&_a=preview#x)");
});

test("absoluteLinks reads CRLF line endings as LF itself: fences and definitions still found", () => {
	assert.equal(absoluteLinks("```\r\n[a](a.md)\r\n```\r\n[b](b.md)\r\n[r]: r.md", ROOT, LINK), `\`\`\`\n[a](a.md)\n\`\`\`\n[b](${P}efforts/devex/b.md)\n[r]: ${P}efforts/devex/r.md`);
});

test("katy:pr --ensure on Azure DevOps sums 105 work PRs in 7 repos to one count line each: no PR listed", async () => {
	const { t, a } = hero();
	try {
		withRoot(a, manyRoot());
		const { run } = manyHosts();
		const r = await ensurePr({ main: a.main, branch: BRANCH, effort: "devex", root: ROOT, run, provider: prov(ADO, fakeHost().run), dryRun: true });
		const lines = r.body!.split("\n\n");
		assert.equal(lines[0], "# Devex");
		assert.deepEqual(lines.slice(1).map((l) => l.replace(/^\*\*([^*]+)\*\*: .*$/, "$1")), ["tool", "hero", "web", "api", "infra", "docs", "mobile"]);
		for (const l of lines.slice(1)) assert.match(l, /^\*\*[^*]+\*\*: \d+ merged · 1 open · 1 draft(?: · \d+ unknown)?$/, l);
		assert.ok(!r.body!.includes("https://"), "no PR listed, no link");
		assert.ok(r.cut === 0 && r.length! < 600, `${r.length}`);
	} finally {
		t.done();
	}
});
