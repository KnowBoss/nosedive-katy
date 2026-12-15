import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { MMDC_MISSING, mmdcRenderer } from "./diagram.ts";
import { ADO_LIMIT, BODY_MAX, closedCut, compose, GITHUB_BODY_MAX, STATE_CONCURRENCY, STATE_DEADLINE_MS, STATE_LOOKUPS, diagramHash, diagramImages, ensurePr, featDocs, featPath, goalsOf, isRecord, OVERVIEW_CLOSE, OVERVIEW_OPEN, overviewOf, picturesOf, prStateOf, prStates, scopePrs } from "./ensure.ts";
import { providerFor, type PrProvider, runCmd, type Runner } from "./pr.ts";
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
		const edit = host.calls.find((c) => c[2] === "edit")!;
		assert.deepEqual(edit.slice(0, 5), ["gh", "pr", "edit", "7", "--repo"]);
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

/** An effort root with a gist, and optionally a `## Goals` body and scopes' `prs:` (one block list, one flow). */
function rootDoc(o: { goals?: boolean; prs?: boolean } = {}) {
	const scopes = o.prs ? `scopes:\n  - ${REPO_ID}:\n      mode: rw\n      prs:\n        - ${GH_PR}\n        - "${GH_DRAFT}"\n  - other-app: {prs: [${ADO_PR}]}\n  - no-prs-here: {}\n` : "";
	const goals = o.goals ? "\n## Goals\n\n- [Faster proof](../../kb/01a2-proof.md): proof in one step\n  - [Preview](../../kb/01a2-preview.md): a preview per PR\n- Fewer prompts <!-- not hidden -->\n" : "";
	return `---\nkind: katy:effort\nid: 01a2675c-0000-7000-8000-000000000001\nname: devex\ngist: "Smoother day-to-day work"\n${scopes}meta:\n  pilot: ${PILOT}\n  branch: ${BRANCH}\n---\n\n# Devex\n${goals}`;
}

/** A fake gh and az for scope PR states: GitHub answers, Azure DevOps fails as a logged-out az does. */
const states: Runner = async (cmd, args) => {
	if (cmd === "gh" && args[2] === GH_PR) return { code: 0, stdout: JSON.stringify({ state: "MERGED", isDraft: false, mergedAt: "2026-12-01T00:00:00Z" }), stderr: "" };
	if (cmd === "gh" && args[2] === GH_DRAFT) return { code: 0, stdout: JSON.stringify({ state: "OPEN", isDraft: true, mergedAt: null }), stderr: "" };
	return { code: 1, stdout: "", stderr: "ERROR: Please run 'az login' to setup account." };
};

test("scopePrs reads each scope entry's prs:, block or flow, and skips entries with none", () => {
	const front = rootDoc({ prs: true }).split("---\n")[1]!;
	assert.deepEqual(scopePrs(front), [
		{ key: REPO_ID, prs: [GH_PR, GH_DRAFT] },
		{ key: "other-app", prs: [ADO_PR] },
	]);
	assert.deepEqual(scopePrs("kind: x\nscopes:\n- a:\n    prs: [https://x.test/1, not-a-url]\nmeta: {}\n"), [{ key: "a", prs: ["https://x.test/1"] }], "a list at column 0, a flow list, URLs only");
	assert.deepEqual(scopePrs("kind: x\nmeta: {}\n"), []);
});

test("goalsOf reads ## Goals, seed's tree or the pilot's own, links made full URLs on the branch", () => {
	const g = goalsOf(rootDoc({ goals: true }), ROOT, (p) => `https://example.test/blob/b/${p}`)!;
	assert.equal(g, "- [Faster proof](https://example.test/blob/b/kb/01a2-proof.md): proof in one step\n  - [Preview](https://example.test/blob/b/kb/01a2-preview.md): a preview per PR\n- Fewer prompts &lt;!-- not hidden -->");
	assert.equal(goalsOf(rootDoc(), ROOT, () => null), null);
	assert.ok(goalsOf(`# X\n\n## Goals\n\n${"- a goal said at some length\n".repeat(200)}`, ROOT, () => null)!.endsWith("\n…"), "clipped at a line");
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

/** Commits the effort root (and its scope's repo doc) to the hero branch and pushes it. */
function withRoot(a: { main: string }, doc: string) {
	sh(a.main, "switch", "-q", "bridge");
	mkdirSync(join(a.main, "efforts", "devex"), { recursive: true });
	mkdirSync(join(a.main, ".nosedive", "repos"), { recursive: true });
	writeFileSync(join(a.main, ROOT), doc);
	writeFileSync(join(a.main, ".nosedive", "repos", `${REPO_ID}.md`), `---\nkind: repo\nid: ${REPO_ID}\nname: tool\n---\n`);
	sh(a.main, "add", ".");
	sh(a.main, "commit", "-q", "-m", "feat(devex): its root");
	sh(a.main, "push", "-q", "origin", `bridge:${BRANCH}`);
}

test("katy:pr --ensure puts the effort's gist, goals and its scopes' PRs, state-marked, above the changes", async () => {
	const { t, a } = hero();
	try {
		withRoot(a, rootDoc({ goals: true, prs: true }));
		const host = fakeHost();
		const r = await ensurePr({ main: a.main, branch: BRANCH, effort: "devex", root: ROOT, run: states, provider: prov(GH, host.run), dryRun: true });
		assert.equal(r.action, "would-create");
		const body = r.body!;
		const blob = `https://github.com/o/hero/blob/${BRANCH}`;
		assert.ok(
			body.startsWith(
				[
					"Smoother day-to-day work",
					"",
					"## Goals",
					"",
					`- [Faster proof](${blob}/kb/01a2-proof.md): proof in one step`,
					`  - [Preview](${blob}/kb/01a2-preview.md): a preview per PR`,
					"- Fewer prompts &lt;!-- not hidden -->",
					"",
					"## Pull requests",
					"",
					"**tool**: 1 merged · 1 draft",
					`- [${GH_DRAFT}](${GH_DRAFT}) (draft)`,
					`- [${GH_PR}](${GH_PR}) (merged)`,
					"",
					"**other-app**: 1 PR",
					`- [${ADO_PR}](${ADO_PR})`,
					"",
					`Changes on \`${BRANCH}\` not yet on \`main\``,
				].join("\n"),
			),
			body,
		);
		assert.ok(!/\b[\w-]+\/[\w-]+#\d+/.test(body), "never owner/repo#n shorthand");
		assert.match(body, new RegExp(`whenever \`${BRANCH}\` is pushed\\. The goals and pull requests come from the effort's root, \`${ROOT}\`: edit them there\\.$`));
		assert.ok(!host.calls.some((c) => c.includes("create")), "a dry run creates nothing");
	} finally {
		t.done();
	}
});

test("katy:pr --ensure renders as before for a root with no goals or scopes' PRs, or none at all", async () => {
	const { t, a } = hero();
	try {
		withRoot(a, rootDoc());
		const plain = await ensurePr({ main: a.main, branch: BRANCH, effort: "devex", provider: prov(GH, fakeHost().run), dryRun: true });
		const bare = await ensurePr({ main: a.main, branch: BRANCH, effort: "devex", root: ROOT, run: async () => assert.fail("no PR to ask about"), provider: prov(GH, fakeHost().run), dryRun: true });
		assert.equal(bare.body, plain.body);
		assert.match(bare.body!, /^Changes on /);
		const gone = await ensurePr({ main: a.main, branch: BRANCH, effort: "devex", root: "efforts/devex/missing.md", provider: prov(GH, fakeHost().run), dryRun: true });
		assert.equal(gone.body, plain.body, "a root that can't be read adds nothing");
	} finally {
		t.done();
	}
});

test("compose with an effort root's about puts it below the overview and above the changes", () => {
	const about = { root: ROOT, gist: "The gist", prs: [{ repo: "tool", links: [{ url: GH_PR, state: "open" as const }] }] };
	const c = compose({ branch: "b", target: "main", subjects: ["feat(x): a change"], shortstat: "", dirstat: "", overview: "Read me first.", about });
	assert.ok(c.body.startsWith(`${OVERVIEW_OPEN}\nRead me first.\n${OVERVIEW_CLOSE}\n\nThe gist\n\n## Pull requests\n\n**tool**: 1 open\n- [${GH_PR}](${GH_PR}) (open)\n\nChanges on \`b\``), c.body);
	assert.equal(overviewOf(c.body), "Read me first.", "the overview is still read back");
});

test("compose makes the effort's part give way over the cap: merged PRs, then open ones, then goals; only the overview fails it", () => {
	const urls = Array.from({ length: 60 }, (_, i) => `https://github.com/o/tool/pull/${1000 + i}`);
	const goals = Array.from({ length: 30 }, (_, i) => `- goal ${i}, said at some length so the lines add up`).join("\n");
	const base = { branch: "b", target: "main", subjects: ["feat(x): a change"], shortstat: "", dirstat: "", limit: ADO_LIMIT };
	const about = (n: number, g?: string, merged = 0) => ({ root: ROOT, doc: "https://example.test/root.md", gist: "The gist", ...(g ? { goals: g } : {}), prs: [{ repo: "tool", links: urls.slice(0, n).map((url, i) => ({ url, state: i < merged ? ("merged" as const) : ("open" as const) })) }] });
	const pointer = "\nEvery pull request is listed in [the effort's root](https://example.test/root.md).\n";
	// Merged PRs go first, open ones listed first and kept: "…and N more merged".
	const merged = compose({ ...base, about: about(45, undefined, 40) });
	assert.equal(merged.overflow, undefined);
	assert.ok(merged.body.length <= BODY_MAX, `${merged.body.length}`);
	assert.match(merged.body, /\n\*\*tool\*\*: 40 merged · 5 open\n- \[https:\/\/github\.com\/o\/tool\/pull\/1040\]\([^)]+\) \(open\)\n/, "the header counts them all, open first");
	assert.ok(urls.slice(40, 45).every((u) => merged.body.includes(`- [${u}](${u}) (open)\n`)), "every open PR kept");
	assert.match(merged.body, /\n- …and \d+ more merged\n/);
	assert.ok(merged.body.includes(pointer));
	// Then open PRs from the end, once no merged one is left; goals untouched while PRs can go.
	const cut = compose({ ...base, about: about(60, goals) });
	assert.equal(cut.overflow, undefined);
	assert.ok(cut.body.length <= BODY_MAX);
	const more = Number(cut.body.match(/\n- …and (\d+) more open\n/)?.[1]);
	assert.ok(more > 0 && more < 60, `${more} cut`);
	assert.ok(cut.body.includes(pointer));
	assert.ok(cut.body.includes(urls[0]!) && !cut.body.includes(urls[59]!), "the first kept, the last cut");
	assert.ok(cut.body.includes(goals), "goals untouched while PRs can go");
	assert.match(cut.body, /\nChanges on `b`/);
	// Then goals lines, never inside a fence (one too long to keep whole).
	const fenced = `${goals}\n\n\`\`\`\n${"code line\n".repeat(300)}\`\`\`\n${goals}`;
	const g = compose({ ...base, about: about(5, fenced) });
	assert.equal(g.overflow, undefined);
	assert.ok(g.body.length <= BODY_MAX);
	assert.match(g.body, /\n- …and 5 more open\n/);
	assert.match(g.body, /\n\*\*tool\*\*: 5 open\n/, "the header stays");
	assert.match(g.body, /- goal 29, said at some length so the lines add up\n…\n/, "cut before the fence, which is never left open");
	assert.ok(!g.body.includes("```"), "no fence left open");
	// Only an overview that leaves no room fails, and the hint names it alone.
	const huge = compose({ ...base, overview: "x".repeat(BODY_MAX), about: about(60, goals) });
	assert.match(huge.overflow!, new RegExp(`^the overview is ${BODY_MAX} characters, leaving no room for the changes under the ${BODY_MAX}-character cap: shorten it to at most \\d+$`));
});

test("compose caps a GitHub description at GitHub's limit, Azure DevOps's at its own", () => {
	const many = Array.from({ length: 400 }, (_, i) => `feat(f${i % 60}.x): change number ${i} with a fairly long line of text to fill it up`);
	const gh = compose({ branch: "b", target: "main", subjects: many, shortstat: "", dirstat: "" });
	assert.ok(gh.body.length > BODY_MAX && gh.body.length <= GITHUB_BODY_MAX, `${gh.body.length}`);
	assert.equal(gh.trimmed, undefined, "nothing trimmed on GitHub");
	const ado = compose({ branch: "b", target: "main", subjects: many, shortstat: "", dirstat: "", host: "ado" });
	assert.ok(ado.body.length <= BODY_MAX);
	assert.match(ado.body, new RegExp(`Trimmed to keep the description under ${ADO_LIMIT} characters`));
});

test("goalsOf falls back to ## What we want, keeps a link's #fragment and leaves absolute links alone", () => {
	const doc = "---\nkind: katy:effort\n---\n\n# X\n\n## What we want\n\n- [a](../../kb/a.md#why) and [b](/kb/b.md) and [c](https://example.test/c)\n";
	assert.equal(goalsOf(doc, ROOT, (p) => `https://example.test/blob/b/${p}`), "- [a](https://example.test/blob/b/kb/a.md#why) and [b](/kb/b.md) and [c](https://example.test/c)");
	assert.equal(goalsOf("# X\n\n## Goals\n\n- seed's\n\n## What we want\n\n- mine\n", ROOT, () => null), "- seed's", "## Goals first");
});

test("closedCut never leaves a fence or an HTML block open", () => {
	const lines = ["- a", "<details><summary>More</summary>", "", "- b", "</details>", "- c", "```", "code", "```", "- d"];
	assert.equal(closedCut(lines, 10), lines.join("\n"));
	assert.equal(closedCut(lines, 8), "- a\n<details><summary>More</summary>\n\n- b\n</details>\n- c", "cut before the open fence");
	assert.equal(closedCut(lines, 4), "- a", "cut before the open details");
	assert.equal(closedCut(["<table>", "<tr><td>x</td></tr>"], 2), "");
});

test("scope PRs: https only, nothing that breaks a link; repo names escaped in their label", () => {
	assert.deepEqual(scopePrs("scopes:\n  - a:\n      prs:\n        - http://example.test/1\n        - https://example.test/2)x\n        - https://example.test/<3>\n        - https://example.test/[4]\n        - https://example.test/5\n"), [{ key: "a", prs: ["https://example.test/5"] }]);
	const c = compose({ branch: "b", target: "main", subjects: [], shortstat: "", dirstat: "", about: { root: ROOT, prs: [{ repo: "a_b*[c]<d>", links: [{ url: GH_PR }] }] } });
	assert.ok(c.body.includes("**a\\_b\\*\\[c\\]\\<d\\>**: 1 PR\n"), c.body);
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

test("closedCut closes a fence only on its own character, at least as long: nested and mixed fences", () => {
	const nested = ["- a", "````", "```", "inner", "```", "````", "- b"];
	assert.equal(closedCut(nested, 7), nested.join("\n"), "```` holds ``` inside it");
	assert.equal(closedCut(nested, 5), "- a", "the inner ``` never closes the ```` opened before it");
	const mixed = ["- a", "```", "~~~", "still code", "```", "- b"];
	assert.equal(closedCut(mixed, 6), mixed.join("\n"), "~~~ inside ``` is code");
	assert.equal(closedCut(mixed, 4), "- a", "~~~ never closes ```");
	assert.equal(closedCut(["- a", "~~~~", "~~~", "x"], 4), "- a");
});

test("goalsOf never ends on a lone opener when not even its first line fits: an ellipsis instead", () => {
	const at = (first: string) => goalsOf(`# X\n\n## Goals\n\n${first}\n${"x".repeat(2000)}\n`, ROOT, () => null);
	assert.equal(at("<details>"), "…");
	assert.equal(at("```"), "…");
	assert.equal(at("~~~~ js"), "…");
	assert.equal(at(`- ${"y".repeat(1600)}`)!.length, 1500, "a plain first line is clipped");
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
		// The edit of an open PR goes the same way.
		const u = await ensurePr({ main: a.main, branch: BRANCH, overview: "Read me first.", provider: prov(GH, run) });
		assert.equal(u.action, "updated");
		const edit = host.calls.find((c) => c[2] === "edit")!;
		assert.deepEqual(edit.slice(-2), ["--body-file", "-"]);
		assert.ok(!edit.includes(host.prs[0]!.body) && host.prs[0]!.body.includes("Read me first."), "the new body is not an argument");
		assert.equal(inputs.at(-1), host.prs[0]!.body, "it went to stdin");
	} finally {
		t.done();
	}
});

test("the fake gh refuses a PR body on argv, as katy must never pass one", async () => {
	const host = fakeHost([{ id: "41", title: "t", body: "old", draft: true, branch: "b", target: "main", state: "open" }]);
	const argv = await host.run("gh", ["pr", "edit", "41", "--repo", "o/hero", "--title", "t", "--body", "new"]);
	assert.notEqual(argv.code, 0);
	assert.equal(host.prs[0]!.body, "old");
	const stdin = await host.run("gh", ["pr", "edit", "41", "--repo", "o/hero", "--title", "t", "--body-file", "-"], { input: "new" });
	assert.deepEqual([stdin.code, host.prs[0]!.body], [0, "new"]);
});

test("runCmd writes input to the CLI's stdin", async () => {
	const r = await runCmd(process.execPath, ["-e", "process.stdin.pipe(process.stdout)"], { input: "a body\nof two lines" });
	assert.deepEqual([r.code, r.stdout], [0, "a body\nof two lines"]);
	const none = await runCmd(process.execPath, ["-e", "process.stdin.pipe(process.stdout)"], { timeoutMs: 3000 });
	assert.deepEqual([none.code, none.stdout], [0, ""], "no input: stdin is closed, never left waiting");
});

test("compose on Azure DevOps shrinks the effort's part before it trims any change: 12 feats stay whole", () => {
	const subjects = Array.from({ length: 12 }, (_, i) => [`feat(feat-${i}): the first change of feat ${i}, said in a full line`, `feat(feat-${i}): the second change of feat ${i}, said in a full line`]).flat();
	const goals = Array.from({ length: 20 }, (_, i) => `- [Goal ${i}](https://example.test/kb/goal-${i}.md): what goal ${i} wants, at length`).join("\n");
	const urls = Array.from({ length: 12 }, (_, i) => `https://dev.azure.com/example-org/example-project/_git/app/pullrequest/${100 + i}`);
	const about = { root: ROOT, doc: "https://example.test/root.md", gist: "The gist", goals, prs: [{ repo: "app", links: urls.map((url) => ({ url, state: "open" as const })) }] };
	const c = compose({ branch: "b", target: "main", subjects, shortstat: "", dirstat: "", host: "ado", about });
	assert.equal(c.overflow, undefined);
	assert.ok(c.body.length <= BODY_MAX, `${c.body.length}`);
	assert.equal(c.truncated, 0, "no feat cut");
	assert.equal(c.trimmed, undefined, "no commit line or gist trimmed");
	for (const s of subjects) assert.ok(c.body.includes(`- ${s.replace(/^feat\([^)]*\): /, "")}\n`), s);
	assert.ok(c.body.startsWith("The gist\n"), "the gist stays");
	assert.ok(/\n- …and \d+ more open\n/.test(c.body) && c.body.includes("\nEvery pull request is listed in"), "the effort's part gave way");
	// And, with the changes too long to fit whole, the effort's part is down to its gist before they are trimmed.
	const long = compose({ branch: "b", target: "main", subjects: [...subjects, ...subjects, ...subjects], shortstat: "", dirstat: "", host: "ado", about });
	assert.ok(long.trimmed, "the changes trimmed too");
	assert.ok(!long.body.includes("## Goals") && !long.body.includes(urls[0]!), "only once goals and PRs are gone");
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

test("closedCut takes a fence indented 4 or more columns past its list item as indented code", () => {
	const code = ["para", "", "    ```", "    code", "- b"];
	assert.equal(closedCut(code, 3), "para\n\n    ```", "indented code opens no fence");
	assert.equal(closedCut(["- a", "    ```", "    x"], 3), "- a", "a fence in a list item is still one");
	assert.equal(closedCut(["- a", "      ```", "x"], 3), "- a\n      ```\nx", "6 columns in a 2-column item is code");
	assert.equal(closedCut(["\t```", "x"], 2), "\t```\nx", "a tab is 4 columns");
});

test("goalsOf leaves relative images as written, rewrites the link around one", () => {
	const doc = "# X\n\n## Goals\n\n- ![shot](shot.png) and [![badge](b.png)](../../kb/a.md)\n";
	assert.equal(goalsOf(doc, ROOT, (p) => `https://example.test/blob/b/${p}`), "- ![shot](shot.png) and [![badge](b.png)](https://example.test/blob/b/kb/a.md)");
});

test("katy:pr --ensure reads a single-quoted gist, its quotes gone", async () => {
	const { t, a } = hero();
	try {
		withRoot(a, rootDoc({ goals: true }).replace('gist: "Smoother day-to-day work"', "gist: 'It''s smoother'"));
		const r = await ensurePr({ main: a.main, branch: BRANCH, effort: "devex", root: ROOT, run: states, provider: prov(GH, fakeHost().run), dryRun: true });
		assert.ok(r.body!.startsWith("It's smoother\n\n## Goals"), r.body!.slice(0, 80));
	} finally {
		t.done();
	}
});

/** A synthetic effort's scope PRs: 15 in each of 7 scopes (the hero's own id among them), on GitHub and Azure DevOps. */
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
/** Each PR's state on its host: per scope one open, one draft, the rest merged. */
const MANY_STATE = new Map(MANY.flatMap((s) => s.prs.map((u, i) => [u, i === 3 ? "open" : i === 9 ? "draft" : "merged"] as const)));
const manyRoot = () => `---\nkind: katy:effort\nid: 01a2675c-0000-7000-8000-000000000001\nname: devex\ngist: "Smoother day-to-day work"\nscopes:\n${MANY.map((s) => `  - ${s.key}:\n      prs:\n${s.prs.map((u) => `        - ${u}\n`).join("")}`).join("")}meta:\n  pilot: ${PILOT}\n---\n\n# Devex\n`;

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

test("katy:pr --ensure on Azure DevOps fits an effort with 105 PRs in 7 scopes: every repo's header, every open and draft PR", async () => {
	const { t, a } = hero();
	try {
		withRoot(a, manyRoot());
		const { run } = manyHosts();
		const r = await ensurePr({ main: a.main, branch: BRANCH, effort: "devex", root: ROOT, run, provider: prov(ADO, fakeHost().run), dryRun: true });
		const body = r.body!;
		assert.ok(body.length <= BODY_MAX, `${body.length}`);
		for (const name of ["tool", "testhero", "web", "api", "infra", "docs", "mobile"]) assert.match(body, new RegExp(`\\n\\*\\*${name}\\*\\*: \\d+ merged · 1 open · 1 draft(?: · \\d+ unknown)?\\n`), name);
		assert.ok(!body.includes(HERO_ID), "the hero's scope is named by its root, never its bare id");
		for (const [u, st] of MANY_STATE) if (st !== "merged") assert.ok(body.includes(`- [${u}](${u}) (${st})\n`), u);
		assert.match(body, /\n- …and \d+ more merged\n/);
		assert.match(body, /\nEvery pull request is listed in \[the effort's root\]\(/);
		assert.match(body, /\nChanges on `/);
		assert.equal(r.truncated ?? 0, 0, "no change cut for the effort's part");
		// On GitHub, everything fits: every PR listed, nothing cut.
		const gh = await ensurePr({ main: a.main, branch: BRANCH, effort: "devex", root: ROOT, run, provider: prov(GH, fakeHost().run), dryRun: true });
		for (const u of MANY_STATE.keys()) assert.ok(gh.body!.includes(`- [${u}](${u})`), u);
		assert.ok(!gh.body!.includes("Every pull request is listed in"), "nothing cut on GitHub");
	} finally {
		t.done();
	}
});

test("a scope keyed by the hero's own id is named by its root doc, else \"hero\"", async () => {
	const { t, a } = hero();
	try {
		const doc = `---\nkind: katy:effort\nid: 01a2675c-0000-7000-8000-000000000001\nname: devex\nscopes:\n  - ${HERO_ID}:\n      prs: [${GH_PR}]\n---\n\n# Devex\n`;
		withRoot(a, doc);
		const named = await ensurePr({ main: a.main, branch: BRANCH, effort: "devex", root: ROOT, run: states, provider: prov(GH, fakeHost().run), dryRun: true });
		assert.match(named.body!, /\n\*\*testhero\*\*: 1 merged\n/);
		sh(a.main, "rm", "-q", `kb/${HERO_ID}.md`);
		sh(a.main, "commit", "-q", "-m", "feat(devex): no root doc");
		sh(a.main, "push", "-q", "origin", `bridge:${BRANCH}`);
		const bare = await ensurePr({ main: a.main, branch: BRANCH, effort: "devex", root: ROOT, run: states, provider: prov(GH, fakeHost().run), dryRun: true });
		assert.match(bare.body!, /\n\*\*hero\*\*: 1 merged\n/);
		assert.ok(!bare.body!.includes(HERO_ID));
	} finally {
		t.done();
	}
});

test("compose on Azure DevOps fits an effort scoped to 60 repos: the headers past the cap become one \"…and N more repos\" line", () => {
	const prs = Array.from({ length: 60 }, (_, i) => ({
		repo: `a-repository-of-the-effort-${i}`,
		links: [0, 1, 2].map((k) => ({ url: `https://dev.azure.com/example-org/example-project/_git/repo-${i}/pullrequest/${100 + k}`, state: k ? ("merged" as const) : ("open" as const) })),
	}));
	const about = { root: ROOT, doc: "https://example.test/root.md", gist: "The gist", goals: "- a goal", prs };
	const c = compose({ branch: "b", target: "main", subjects: ["feat(x): a change"], shortstat: "", dirstat: "", host: "ado", about });
	assert.equal(c.overflow, undefined, c.overflow);
	assert.ok(c.body.length <= BODY_MAX, `${c.body.length}`);
	const more = Number(c.body.match(/\n…and (\d+) more repos \(see the effort's root\)\n/)?.[1]);
	const listed = c.body.split("\n").filter((l) => /^\*\*a-repository-of-the-effort-\d+\*\*: 2 merged · 1 open$/.test(l)).length;
	assert.ok(more > 0 && listed > 0, `${listed} listed, ${more} more`);
	assert.equal(listed + more, 60, "every repo listed or counted");
	assert.ok(c.body.includes("\n**a-repository-of-the-effort-0**: ") && !c.body.includes("**a-repository-of-the-effort-59**"), "cut from the end");
	assert.ok(c.body.includes("\nEvery pull request is listed in [the effort's root](https://example.test/root.md).\n"));
	assert.ok(c.body.includes("\n- a change\n") && c.truncated === 0 && c.trimmed === undefined, "the changes stay whole");
	// With no room even for its gist, the hint names the effort's part, never "the overview is 0 characters".
	const tight = compose({ branch: "b", target: "main", subjects: ["feat(x): a change"], shortstat: "", dirstat: "", limit: 1000, about: { ...about, gist: "g".repeat(1200) } });
	assert.match(tight.overflow!, /^the effort's part \(its gist and pull requests, from `efforts\/devex\/[^`]+`\) is \d+ characters, leaving no room for the changes under the 950-character cap: shorten the effort's gist by \d+ characters$/);
	assert.ok(!tight.overflow!.includes("overview"));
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

test("compose says which states a cut tail holds: one, \"…and N more merged\"; mixed, \"…and N more (merged/closed)\"", () => {
	const links = Array.from({ length: 80 }, (_, i) => ({ url: `https://github.com/o/tool/pull/${1000 + i}`, state: i % 2 ? ("closed" as const) : ("merged" as const) }));
	const base = { branch: "b", target: "main", subjects: ["feat(x): a change"], shortstat: "", dirstat: "", limit: ADO_LIMIT };
	const mixed = compose({ ...base, about: { root: ROOT, prs: [{ repo: "tool", links }] } });
	assert.match(mixed.body, /\n- …and \d+ more \(merged\/closed\)\n/);
	const unknown = compose({ ...base, about: { root: ROOT, prs: [{ repo: "tool", links: links.map((l, i) => (i % 8 ? { url: l.url } : { ...l, state: "merged" as const })) }] } });
	assert.match(unknown.body, /\n- …and \d+ more \(unknown\/merged\)\n/, "those of no known state listed before the settled, and cut after them");
	const one = compose({ ...base, about: { root: ROOT, prs: [{ repo: "tool", links: links.map((l) => ({ ...l, state: "merged" as const })) }] } });
	assert.match(one.body, /\n- …and \d+ more merged\n/);
	const none = compose({ ...base, about: { root: ROOT, prs: [{ repo: "tool", links: links.map((l) => ({ url: l.url })) }] } });
	assert.match(none.body, /\n- …and \d+ more\n/);
});
