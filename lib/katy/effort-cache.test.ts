import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parseBatch } from "./catfile.ts";
import { addRootsLine, clearEffortCache, type Effort, effortCacheSize, effortsAt, type EffortOpts, parseEffort, readEfforts, rootsOf } from "./efforts.ts";
import { effortDoc } from "./test-crud.ts";
import { DIVE_BRANCH, git, out1, trunkOf } from "./gitx.ts";
import { commit, sh, team } from "./test-team.ts";

// The effort scan reads each commit once (cached by sha) and its blobs through one `cat-file --batch`. These tests hold
// it to what the scan it replaced answered (a `rev-parse` per ref and a `git show` per file, kept here as the
// reference), on fixture heroes with many branches, and check the cache lets go of what moved.

/** The scan as it was before the cache: kept verbatim as the reference the cached one must match. */
async function legacyEffortsAt(main: string, rev: string): Promise<Effort[]> {
	const cfg = await git(main, ["show", `${rev}:.nosedive/config.yaml`]);
	if (cfg.code !== 0) return [];
	const out: Effort[] = [];
	for (const path of rootsOf(cfg.stdout)) {
		const doc = await git(main, ["show", `${rev}:${path}`]);
		const e = doc.code === 0 ? parseEffort(doc.stdout, path) : null;
		if (e) out.push(e);
	}
	return out;
}

async function legacyReadEfforts(o: EffortOpts): Promise<Effort[]> {
	const trunk = await trunkOf(o.main);
	const revs = ["HEAD", `refs/remotes/origin/${trunk}`];
	const listed = await out1(o.main, ["for-each-ref", "--format=%(refname)", "refs/heads/", "refs/remotes/origin/nosedive/katy/effort/", "refs/remotes/origin/nosedive/effort/", `refs/remotes/origin/nosedive/pilot/${o.pilot}`, `refs/remotes/origin/nosedive/pilot/${o.pilot}/`]);
	for (const r of (listed ?? "").split("\n").filter(Boolean)) if (!DIVE_BRANCH.test(r.replace(/^refs\/heads\//, ""))) revs.push(r);
	const shas = new Set<string>();
	const seen = new Map<string, Effort>();
	for (const r of revs) {
		const sha = await out1(o.main, ["rev-parse", "-q", "--verify", `${r}^{commit}`]);
		if (!sha || shas.has(sha)) continue;
		shas.add(sha);
		for (const e of await legacyEffortsAt(o.main, r)) if (!seen.has(e.name)) seen.set(e.name, e);
	}
	return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const doc = (name: string, gist = `The ${name} effort`, lead = "test-pilot", branch = `nosedive/effort/${name}`) => effortDoc({ id: `${name}-id`, name, lead, branch, gist });

/** Puts an effort root on the checkout's branch (its doc and its roots line), committed. */
function addEffort(main: string, name: string, text = doc(name)) {
	const path = `efforts/${name}/${name}-id.md`;
	const config = readFileSync(join(main, ".nosedive", "config.yaml"), "utf8");
	return commit(main, `effort ${name}`, { [path]: text, ".nosedive/config.yaml": addRootsLine(config, path) });
}

/** Both scans, cold and warm, agree; returns the answer. */
async function same(o: EffortOpts, why: string): Promise<Effort[]> {
	const want = await legacyReadEfforts(o);
	clearEffortCache();
	assert.deepEqual(await readEfforts(o), want, `${why}: cold`);
	assert.deepEqual(await readEfforts(o), want, `${why}: warm`);
	return want;
}

/**
 * A hero with many branches: local ones, effort and pilot branches on origin (and another pilot's, unread), a dive
 * branch (skipped), a branch whose root is missing, one listing a non-effort doc, one with a flow-style roots line, a
 * CRLF doc, a gist in other scripts, and one effort's name on two branches (the first rev wins).
 */
function fixture() {
	const t = team(1);
	const o = t.machines[0]!;
	const m = o.main;
	const base = sh(m, "rev-parse", "HEAD");
	const branch = (name: string, from = base) => sh(m, "switch", "-q", "-c", name, from);
	branch("alpha");
	addEffort(m, "alpha");
	sh(m, "push", "-q", "origin", "alpha:nosedive/effort/alpha");
	branch("beta");
	addEffort(m, "beta", doc("beta", "Beta: café, 日本語, “quotes”"));
	addEffort(m, "alpha", doc("alpha", "alpha as beta's branch says it"));
	sh(m, "push", "-q", "origin", "beta:nosedive/pilot/test-pilot/beta");
	branch("crlf");
	addEffort(m, "crlf", doc("crlf").replace(/\n/g, "\r\n"));
	branch("gone-root");
	commit(m, "a root whose doc is missing", { ".nosedive/config.yaml": addRootsLine(readFileSync(join(m, ".nosedive", "config.yaml"), "utf8"), "efforts/nowhere/x.md") });
	branch("flow");
	commit(m, "flow roots", { "efforts/flow/f.md": doc("flow"), ".nosedive/config.yaml": `id: x\nroots: [kb/01a25000-0000-7000-8000-0000000000ae.md, efforts/flow/f.md]\n` });
	branch("no-config");
	sh(m, "rm", "-q", ".nosedive/config.yaml");
	commit(m, "no config");
	branch("nosedive-0123456789ab-01a25000-0000-7000-8000-00000000d1fe");
	addEffort(m, "dive-only");
	branch("other-pilot");
	addEffort(m, "theirs", doc("theirs", "Another pilot's", "pilot-b"));
	sh(m, "push", "-q", "origin", "other-pilot:nosedive/pilot/pilot-b/theirs");
	sh(m, "switch", "-q", "--detach");
	sh(m, "branch", "-q", "-D", "other-pilot");
	for (let i = 0; i < 12; i++) {
		branch(`many-${i}`, i % 2 ? "alpha" : base);
		if (i % 3 === 0) addEffort(m, `many-${i}`);
	}
	sh(m, "tag", "-a", "-m", "a tag", "v1", "alpha");
	sh(m, "switch", "-q", "main");
	sh(m, "fetch", "-q", "origin");
	return { t, o };
}

test("the cached scan answers as the scan it replaced, on a hero with many branches", async () => {
	const { t, o } = fixture();
	try {
		const all = await same(o, "every branch");
		assert.deepEqual(all.map((e) => e.name), ["alpha", "beta", "crlf", "flow", "many-0", "many-3", "many-6", "many-9"], "the dive branch and another pilot's branch add nothing");
		assert.equal(all.find((e) => e.name === "beta")!.gist, "Beta: café, 日本語, “quotes”");
		clearEffortCache();
		const together = await Promise.all(Array.from({ length: 5 }, () => readEfforts(o)));
		for (const got of together) assert.deepEqual(got, all, "overlapping cold scans share one read and agree");
		await same({ ...o, pilot: "pilot-b" }, "another pilot");
		await same({ ...o, pilot: "" }, "no pilot");
		sh(o.main, "switch", "-q", "beta");
		const onBeta = await same(o, "HEAD on beta");
		assert.equal(onBeta.find((e) => e.name === "alpha")!.gist, "alpha as beta's branch says it", "HEAD's root wins");
		sh(o.main, "switch", "-q", "--detach", "v1");
		await same(o, "HEAD detached at a tag");
		sh(o.main, "switch", "-q", "main");
		for (const rev of ["HEAD", "beta", "v1", "flow", "crlf", "no-config", "nothing-here"]) {
			const want = await legacyEffortsAt(o.main, rev);
			clearEffortCache();
			assert.deepEqual(await effortsAt(o.main, rev), want, `effortsAt ${rev}: cold`);
			assert.deepEqual(await effortsAt(o.main, rev), want, `effortsAt ${rev}: warm`);
		}
	} finally {
		t.done();
	}
});

test("the effort cache lets go of what moved: a branch moves, a doc changes, a branch is deleted", async () => {
	const { t, o } = fixture();
	try {
		await same(o, "start");
		const held = effortCacheSize();
		// Nothing moved: no commit read again.
		await readEfforts(o);
		assert.equal(effortCacheSize(), held, "a warm scan reads no new commit");
		// A branch moves: a new effort on it.
		sh(o.main, "switch", "-q", "many-1");
		addEffort(o.main, "moved");
		sh(o.main, "switch", "-q", "main");
		assert.ok((await readEfforts(o)).some((e) => e.name === "moved"), "the moved branch's new effort is read");
		assert.equal(effortCacheSize(), held + 1, "only the moved tip is read");
		assert.deepEqual(await readEfforts(o), await legacyReadEfforts(o));
		// A doc changes on a branch.
		sh(o.main, "switch", "-q", "crlf");
		const path = "efforts/crlf/crlf-id.md";
		commit(o.main, "crlf's gist", { [path]: doc("crlf", "A new gist for crlf") });
		sh(o.main, "switch", "-q", "main");
		assert.equal((await readEfforts(o)).find((e) => e.name === "crlf")!.gist, "A new gist for crlf");
		assert.deepEqual(await readEfforts(o), await legacyReadEfforts(o));
		// A branch is deleted, locally and on origin.
		sh(o.main, "branch", "-q", "-D", "beta");
		sh(o.main, "push", "-q", "origin", ":nosedive/pilot/test-pilot/beta");
		sh(o.main, "fetch", "-q", "--prune", "origin");
		const after = await readEfforts(o);
		assert.ok(!after.some((e) => e.name === "beta"), "the deleted branch's effort is gone");
		assert.deepEqual(after, await legacyReadEfforts(o));
		// What a scan hands out is a copy: changing it never changes the next scan's answer.
		after[0]!.gist = "changed by a caller";
		after[0]!.goals.push("x.md");
		assert.deepEqual(await readEfforts(o), await legacyReadEfforts(o));
	} finally {
		t.done();
	}
});

test("parseBatch reads cat-file's answer, missing objects and multi-byte text included", () => {
	const body = Buffer.from("é\nline\n", "utf8");
	const buf = Buffer.concat([Buffer.from(`abc123 blob ${body.length}\n`), body, Buffer.from("\nx:y missing\nabc124 tree 0\n\n")]);
	const got = parseBatch(buf, ["a:b", "x:y", "t"]);
	assert.deepEqual([...got!.entries()], [
		["a:b", { type: "blob", text: "é\nline\n" }],
		["x:y", null],
		["t", { type: "tree", text: "" }],
	]);
	assert.equal(parseBatch(Buffer.from("abc blob 99\nshort\n"), ["a"]), null, "a cut answer doesn't parse");
});

test("discovery scans the hero's origin nosedive/katy/effort/ branches (katy#369): an effort only there is found", async () => {
	const t = team(1);
	const o = t.machines[0]!;
	try {
		const m = o.main;
		sh(m, "switch", "-q", "-c", "gamma");
		addEffort(m, "gamma", doc("gamma", "The gamma effort", "test-pilot", "nosedive/katy/effort/gamma"));
		sh(m, "push", "-q", "origin", "gamma:nosedive/katy/effort/gamma");
		sh(m, "switch", "-q", "main");
		sh(m, "branch", "-q", "-D", "gamma");
		sh(m, "fetch", "-q", "origin");
		clearEffortCache();
		const found = (await readEfforts(o)).find((e) => e.name === "gamma");
		assert.equal(found?.branch, "nosedive/katy/effort/gamma", "found on refs/remotes/origin/nosedive/katy/effort/");
	} finally {
		t.done();
	}
});
