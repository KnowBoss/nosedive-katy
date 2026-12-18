import assert from "node:assert/strict";
import { test } from "node:test";
import { azProvider, type Runner } from "./pr.ts";
import { proofSection, readProof, readValue } from "./ready.ts";
import { prCommand } from "./team.ts";

// `katy:pr --ready-check`: every host here is a fake runner (no real PR is read); a PR is synthetic.

const HEAD = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const OLD = "0123456789abcdef0123456789abcdef01234567";
type Fake = { state?: string; draft?: boolean; body?: string; head?: string; rollup?: Record<string, unknown>[]; mergeable?: string; merge?: string; behind?: string | number; viewFails?: string; apiFails?: boolean };
const ok = (name: string, conclusion = "SUCCESS") => ({ __typename: "CheckRun", name, status: "COMPLETED", conclusion });
const GREEN = [ok("ci"), ok("dco")];
const VALUE = "## Value\n\nReviewers see the change working without running it.\n\n";
const PROOF = `${VALUE}## Proof\n\nRan against commit ${HEAD.slice(0, 7)}: all passes.\n`;

/** A fake gh: `pr view` answers the PR fake for its number, `api` answers the compare's behind_by. */
const gh = (prs: Record<string, Fake>, calls: string[][] = []): Runner => async (cmd, args) => {
	calls.push([cmd, ...args]);
	if (cmd !== "gh") return { code: "ENOENT", stdout: "", stderr: "" };
	if (args[0] === "pr") {
		const f = prs[args[2]!];
		if (!f) return { code: 1, stdout: "", stderr: "GraphQL: Could not resolve to a PullRequest" };
		if (f.viewFails) return { code: 1, stdout: "", stderr: f.viewFails };
		return { code: 0, stderr: "", stdout: JSON.stringify({ number: Number(args[2]), url: `https://github.com/o/r/pull/${args[2]}`, state: f.state ?? "OPEN", isDraft: f.draft ?? false, headRefOid: f.head ?? HEAD, baseRefName: "main", body: f.body ?? PROOF, mergeable: f.mergeable ?? "MERGEABLE", mergeStateStatus: f.merge ?? "CLEAN", statusCheckRollup: f.rollup ?? GREEN }) };
	}
	if (args[0] === "api") {
		const f = prs[args.some((a) => a.includes("/compare/")) ? calls.filter((c) => c[1] === "pr").pop()![3]! : ""];
		return f?.apiFails ? { code: 1, stdout: "", stderr: "HTTP 404" } : { code: 0, stdout: `${f?.behind ?? 0}\n`, stderr: "" };
	}
	return { code: 1, stdout: "", stderr: "unexpected" };
};

async function check(prs: Record<string, Fake>, refs: string[]) {
	const calls: string[][] = [];
	const r = (await prCommand({ readyCheck: true, ref: refs }, { cwd: "/nonexistent", run: gh(prs, calls) })) as { prs: Record<string, any>[] };
	return { prs: r.prs, calls };
}

test("an open, published PR with green CI and DCO, not behind, mergeable, and a Proof naming the head is ready", async () => {
	const { prs } = await check({ "1": {} }, ["o/r#1"]);
	assert.deepEqual(prs[0], { repo: "o/r", number: 1, url: "https://github.com/o/r/pull/1", state: "open", draft: false, head: HEAD, base: "main", ci: "success", behindMain: 0, mergeable: "clean", dco: "success", proof: { present: true, names: HEAD.slice(0, 7), current: true, na: false }, value: { present: true, filled: true }, ready: true, blockers: [] });
});

test("each blocker alone makes the PR not ready and is named", async () => {
	const cases: [string, Fake, RegExp][] = [
		["draft", { draft: true }, /^draft$/],
		["merged", { state: "MERGED" }, /^merged$/],
		["closed", { state: "CLOSED" }, /^closed$/],
		["ci failing", { rollup: [ok("ci", "FAILURE"), ok("dco")] }, /^CI failure$/],
		["ci pending", { rollup: [{ __typename: "CheckRun", name: "ci", status: "IN_PROGRESS", conclusion: "" }, ok("dco")] }, /^CI pending$/],
		["no ci", { rollup: [ok("dco")] }, /^no CI reported/],
		["dco failing", { rollup: [ok("ci"), ok("dco", "FAILURE")] }, /^DCO failure$/],
		["no dco", { rollup: [ok("ci")] }, /^no DCO check/],
		["behind", { behind: 2 }, /^behind main by 2$/],
		["behind unreadable", { apiFails: true }, /^behind main unknown$/],
		["conflict", { mergeable: "CONFLICTING", merge: "DIRTY" }, /^conflicts with main$/],
		["blocked", { merge: "BLOCKED" }, /^blocked by the branch's rules$/],
		["unknown mergeable", { mergeable: "UNKNOWN", merge: "UNKNOWN" }, /^mergeable unknown$/],
		["no proof", { body: `${VALUE}## What\n\nA change.` }, /^no Proof$/],
		["no value", { body: `## Spec\n\nA change.\n\n## Proof\n\nRan against commit ${HEAD.slice(0, 7)}.` }, /^no Value$/],
		["empty value", { body: `## Value\n\n<!-- Who benefits, and how. -->\n\n-\n\n## Proof\n\nRan against commit ${HEAD.slice(0, 7)}.` }, /^Value is empty$/],
		["old proof", { body: `${VALUE}## Proof\n\nRan against commit ${OLD.slice(0, 7)}.` }, new RegExp(`^Proof names ${OLD.slice(0, 7)}, not the head ${HEAD.slice(0, 7)}$`)],
		["proof names nothing", { body: `${VALUE}## Proof\n\nIt works.` }, /^Proof doesn't name the head/],
	];
	for (const [name, fake, want] of cases) {
		const [p] = (await check({ "1": fake }, ["o/r#1"])).prs;
		assert.equal(p!.ready, false, name);
		const own = (p!.blockers as string[]).filter((b) => want.test(b));
		assert.equal(own.length, 1, `${name}: ${JSON.stringify(p!.blockers)}`);
	}
	// "Alone": a PR with one fault lists no other.
	for (const fake of [{ state: "MERGED" }, { draft: true }, { behind: 1 }, { rollup: [ok("ci", "FAILURE"), ok("dco")] }, { body: `${VALUE}no proof here` }, { body: PROOF.replace(VALUE, "") }]) assert.equal((await check({ "1": fake }, ["o/r#1"])).prs[0]!.blockers.length, 1);
});

test("an unreadable CI or DCO is a blocker, never a pass; a failed commit status counts", async () => {
	const status = (context: string, state: string) => ({ __typename: "StatusContext", context, state });
	assert.equal((await check({ "1": { rollup: [status("ci", "SUCCESS"), status("dco", "SUCCESS")] } }, ["o/r#1"])).prs[0]!.ready, true);
	assert.deepEqual((await check({ "1": { rollup: [status("ci", "ERROR"), status("dco", "SUCCESS")] } }, ["o/r#1"])).prs[0]!.blockers, ["CI failure"]);
	assert.deepEqual((await check({ "1": { rollup: [] } }, ["o/r#1"])).prs[0]!.blockers, ["no CI reported on the head", "no DCO check reported"]);
});

test("a PR the host can't be asked about is not ready, with the reason; several PRs are one answer", async () => {
	const { prs } = await check({ "1": {}, "2": { draft: true }, "3": { viewFails: "To get started with GitHub CLI, please run:  gh auth login" } }, ["o/r#1", "o/r#2", "o/r#3", "o/r#99"]);
	assert.deepEqual(prs.map((p) => [p.number, p.ready]), [[1, true], [2, false], [3, false], [99, false]]);
	assert.match(prs[2]!.blockers[0], /^unreadable: gh isn't logged in/);
	assert.match(prs[3]!.blockers[0], /^unreadable: no PR 99 in o\/r/);
});

test("it only reads: every gh call is a view or a GET api", async () => {
	const { calls } = await check({ "1": {}, "2": { state: "MERGED" } }, ["o/r#1", "o/r#2"]);
	for (const c of calls) assert.ok((c[1] === "pr" && c[2] === "view") || (c[1] === "api" && !c.includes("-X") && !c.includes("--method")), c.join(" "));
	// A merged PR is not compared against main.
	assert.equal(calls.filter((c) => c[1] === "api").length, 1);
});

test("a ref that isn't a PR is invalid", async () => {
	await assert.rejects(check({}, ["nonsense"]), /isn't a PR: write its URL/);
});

test("a GitHub PR's URL is a ref, as katy:agent --pr records it and the wind-down prints it, any tab or fragment after it", async () => {
	const { prs, calls } = await check({ "114": { behind: 2 }, "7": { draft: true } }, ["https://github.com/o/r/pull/114", "https://github.com/o/r/pull/7/files#discussion_r1"]);
	assert.deepEqual(prs.map((p) => [p.repo, p.number, p.ready, p.behindMain]), [["o/r", 114, false, 2], ["o/r", 7, false, 0]]);
	// The URL's host goes to gh, github.com included, so GH_HOST can't send the read to another host.
	assert.ok(calls.filter((c) => c[1] === "pr").every((c) => c[4] === "--repo" && c[5] === "github.com/o/r"), JSON.stringify(calls));
	assert.ok(calls.filter((c) => c[1] === "api").every((c) => c[2] === "--hostname" && c[3] === "github.com"), JSON.stringify(calls));
});

test("a GitHub Enterprise PR's URL is read on its host only when KATY_GH_HOSTS trusts it; any other host is untrusted-host", async () => {
	const calls: string[][] = [];
	const url = "https://ghe.example.com/o/r/pull/3";
	const r = (await prCommand({ readyCheck: true, ref: [url] }, { cwd: "/nonexistent", run: gh({ "3": {} }, calls), env: { KATY_GH_HOSTS: "GHE.example.com" } })) as { prs: Record<string, any>[] };
	assert.equal(r.prs[0]!.ready, true);
	assert.ok(calls.some((c) => c[1] === "pr" && c.includes("ghe.example.com/o/r")), JSON.stringify(calls));
	const none: string[][] = [];
	await assert.rejects(prCommand({ readyCheck: true, ref: [url] }, { cwd: "/nonexistent", run: gh({ "3": {} }, none), env: {} }), (e: any) => e.code === "untrusted-host");
	assert.deepEqual(none, []);
	await assert.rejects(check({}, ["http://github.com/o/r/pull/1"]), (e: any) => e.code === "invalid");
	await assert.rejects(check({}, ["https://github.com/o/r/issues/1"]), (e: any) => e.code === "invalid");
	await assert.rejects(check({}, ["https://a.b.visualstudio.com/Proj/_git/widgets/pullrequest/5"]), (e: any) => e.code === "invalid");
});

test("an Azure DevOps PR's URL is a ref, on dev.azure.com or <org>.visualstudio.com, read through az", async () => {
	const pr = { pullRequestId: 5, status: "active", isDraft: false, title: "t", description: PROOF, sourceRefName: "refs/heads/b", targetRefName: "refs/heads/main", lastMergeSourceCommit: { commitId: HEAD }, mergeStatus: "succeeded" };
	const calls: string[][] = [];
	const run: Runner = async (cmd, args) => {
		calls.push([cmd, ...args]);
		if (cmd !== "az") return { code: "ENOENT", stdout: "", stderr: "" };
		const out = args[1] === "pr" && args[2] === "show" ? pr : args[1] === "pr" ? [] : args[0] === "devops" ? 0 : null;
		return { code: 0, stdout: JSON.stringify(out), stderr: "" };
	};
	const refs = ["https://dev.azure.com/acme/Proj/_git/widgets/pullrequest/5", "https://acme.visualstudio.com/DefaultCollection/Proj/_git/widgets/pullrequest/5?discussionId=2"];
	const r = (await prCommand({ readyCheck: true, ref: refs }, { cwd: "/nonexistent", run })) as { prs: Record<string, any>[] };
	assert.deepEqual(r.prs.map((p) => [p.repo, p.number]), [["acme/Proj/widgets", 5], ["acme/Proj/widgets", 5]]);
	const shows = calls.filter((c) => c[2] === "pr" && c[3] === "show");
	assert.equal(shows.length, 2);
	assert.ok(shows.every((c) => c.includes("https://dev.azure.com/acme") && c[c.indexOf("--id") + 1] === "5"), JSON.stringify(shows));
});

test("the Proof: a hex prefix of the head; an old head is stale; n/a needs a reason; a heading ends its section", () => {
	assert.equal(readProof(`## Proof\nrun at ${HEAD}`, HEAD).current, true);
	assert.equal(readProof("## Proof\nrun at abcdef1", HEAD).current, false);
	assert.deepEqual(readProof("## Proof\nn/a, a docs-only change with nothing to run", HEAD), { present: true, names: null, current: true, na: true });
	assert.equal(readProof("## Proof\nn/a", HEAD).current, false);
	assert.equal(readProof(`## Proof\nok\n## Notes\n${HEAD.slice(0, 7)}`, HEAD).current, false);
	assert.equal(readProof(`## Proof\n### Run\n${HEAD.slice(0, 7)}\n## Notes`, HEAD).current, true);
	assert.equal(proofSection("## Proof\n```\n## not a heading\n```\nx"), "## Proof\n```\n## not a heading\n```\nx");
	assert.equal(readProof("nothing", HEAD).present, false);
});

test("the Value: present when its heading is; filled only by words, not a template comment, a bare bullet or a placeholder", () => {
	assert.deepEqual(readValue("## Spec\nx"), { present: false, filled: false });
	assert.deepEqual(readValue("## Value\n\nPilots skip a manual step.\n## Proof\nx"), { present: true, filled: true });
	assert.deepEqual(readValue("## Value\n<!-- Who benefits -->\n- \n## Proof\nRan the whole suite."), { present: true, filled: false });
	assert.deepEqual(readValue("## Value\n\nn/a\n"), { present: true, filled: false });
	assert.deepEqual(readValue("## Value\n\n- TODO\n"), { present: true, filled: false });
	assert.deepEqual(readValue("### Value (for reviewers)\n- Faster reviews."), { present: true, filled: true });
	// A later section's words don't fill an empty Value.
	assert.equal(readValue("## Value\n\n## Spec\nLots of words here.").filled, false);
	// A plain "low value, close it" is a Value: saying so is the point.
	assert.deepEqual(readValue("## Value\n\nLow: nobody hits this today. Close it unless a pilot asks."), { present: true, filled: true });
});

test("Value is required whatever else is true: a Proof of n/a with a reason still needs it", async () => {
	const na = "## Proof\n\nn/a, a docs-only change with nothing to run.\n";
	const [without] = (await check({ "1": { body: `## Spec\n\nDocs.\n\n${na}` } }, ["o/r#1"])).prs;
	assert.equal(without!.proof.na, true);
	assert.deepEqual([without!.ready, without!.blockers], [false, ["no Value"]]);
	const [empty] = (await check({ "1": { body: `## Value\n\nn/a\n\n${na}` } }, ["o/r#1"])).prs;
	assert.deepEqual([empty!.ready, empty!.blockers], [false, ["Value is empty"]]);
	const [filled] = (await check({ "1": { body: `${VALUE}${na}` } }, ["o/r#1"])).prs;
	assert.deepEqual([filled!.ready, filled!.blockers, filled!.value], [true, [], { present: true, filled: true }]);
});

test("a Proof naming an old head is stale even when it also says n/a somewhere", () => {
	const p = readProof(`## Proof\n\nRan against commit ${OLD.slice(0, 7)}; the deploy step: n/a, no live service here.`, HEAD);
	assert.deepEqual(p, { present: true, names: OLD.slice(0, 7), current: false, na: false });
});

test("the head named in the Proof's heading line counts", async () => {
	assert.equal(readProof(`## Proof (synthetic run at ${HEAD.slice(0, 7)})\n\nAll passes.`, HEAD).current, true);
	const [p] = (await check({ "1": { body: `${VALUE}## Proof (at ${HEAD.slice(0, 9)})\n\nAll passes.` } }, ["o/r#1"])).prs;
	assert.deepEqual([p!.ready, p!.blockers], [true, []]);
});

test("mergeStateStatus UNKNOWN, or a value it doesn't know, is mergeable unknown and a blocker, never clean", async () => {
	for (const merge of ["UNKNOWN", "SOMETHING_NEW", ""]) {
		const [p] = (await check({ "1": { mergeable: "MERGEABLE", merge } }, ["o/r#1"])).prs;
		assert.deepEqual([p!.mergeable, p!.ready, p!.blockers], ["unknown", false, ["mergeable unknown"]], merge);
	}
	for (const merge of ["CLEAN", "HAS_HOOKS", "UNSTABLE"]) assert.equal((await check({ "1": { merge } }, ["o/r#1"])).prs[0]!.mergeable, "clean", merge);
	assert.equal((await check({ "1": { mergeable: "MERGEABLE", merge: "DIRTY" } }, ["o/r#1"])).prs[0]!.mergeable, "conflict");
});

test("CI whose every check was skipped or neutral is none, not success; a skipped check beside a green one is ignored", async () => {
	const [p] = (await check({ "1": { rollup: [ok("ci", "SKIPPED"), ok("lint", "NEUTRAL"), ok("dco")] } }, ["o/r#1"])).prs;
	assert.deepEqual([p!.ci, p!.ready, p!.blockers], ["none", false, ["no CI reported on the head"]]);
	assert.equal((await check({ "1": { rollup: [ok("ci"), ok("docs", "SKIPPED"), ok("dco")] } }, ["o/r#1"])).prs[0]!.ci, "success");
	assert.equal((await check({ "1": { rollup: [ok("ci"), ok("dco", "SKIPPED")] } }, ["o/r#1"])).prs[0]!.dco, "none");
});

test("az: build policies are CI, a policy named DCO the sign-off, behind-ness from the diffs API", async () => {
	const pr = { pullRequestId: 5, status: "active", isDraft: false, title: "t", description: PROOF, sourceRefName: "refs/heads/b", targetRefName: "refs/heads/main", lastMergeSourceCommit: { commitId: HEAD }, mergeStatus: "succeeded" };
	const pol = [{ status: "approved", configuration: { type: { displayName: "Build" }, settings: { displayName: "ci" } } }, { status: "rejected", configuration: { type: { displayName: "Build" }, settings: { displayName: "DCO" } } }];
	const calls: string[][] = [];
	const run: Runner = async (cmd, args) => {
		calls.push(args);
		const out = args[1] === "pr" && args[2] === "show" ? pr : args[1] === "pr" ? pol : args[0] === "devops" ? 3 : null;
		return { code: 0, stdout: JSON.stringify(out), stderr: "" };
	};
	const got = await azProvider({ host: "ado", org: "o", project: "p", repo: "r" }, run).facts("5");
	assert.ok(got.ok);
	assert.deepEqual([got.facts.ci, got.facts.dco, got.facts.behind, got.facts.mergeable, got.facts.head, got.facts.state], ["success", "failure", 3, "clean", HEAD, "open"]);
	assert.ok(calls.every((c) => c[0] === "repos" ? (c[1] === "pr" && (c[2] === "show" || c[2] === "policy")) : c[0] === "devops" && c.includes("--resource") && c.includes("diffs")));
	assert.equal((await azProvider({ host: "ado", org: "o", project: "p", repo: "r" }, async () => ({ code: 1, stdout: "", stderr: "TF401180: The requested pull request was not found" })).facts("9")).ok, false);
});
