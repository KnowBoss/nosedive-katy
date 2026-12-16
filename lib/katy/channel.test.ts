import assert from "node:assert/strict";
import { test } from "node:test";
import { openDecidesOf, retryBusy, supersededOf, type KatyEvent } from "./channel.ts";

function fail(code: string) {
	return Object.assign(new Error(code), { code });
}

test("a superseded question (katy's re-ask, the pilot's dismiss) leaves the open Decides; an answered one isn't superseded", () => {
	const ask = (id: string, at: string, extra: Partial<Extract<KatyEvent, { kind: "question" }>> = {}): KatyEvent => ({ kind: "question", id, at, text: id, options: [{ id: `${id}-o`, label: "Go" }], session: "s1", ...extra });
	const events: KatyEvent[] = [
		ask("q1", "2026-01-01T00:00:01Z"),
		ask("q2", "2026-01-01T00:00:02Z", { thread: "q1", supersedes: ["q1"] }),
		ask("q3", "2026-01-01T00:00:03Z"),
		ask("q4", "2026-01-01T00:00:04Z"),
		{ kind: "answer", id: "a4", at: "2026-01-01T00:00:05Z", question: "q4", option: "q4-o", user: "pilot" },
		ask("q5", "2026-01-01T00:00:06Z", { thread: "q4", supersedes: ["q4"] }),
		{ kind: "thread", id: "c3", at: "2026-01-01T00:00:07Z", thread: "q3", action: "closed", by: "pilot", user: "pilot" },
		{ kind: "signal", id: "d3", at: "2026-01-01T00:00:08Z", type: "request", data: { action: "dismiss", question: "q3" }, thread: "q3", user: "pilot" },
	];
	assert.deepEqual(openDecidesOf(events).map((d) => d.id), ["q2", "q5"], "q1 re-asked, q3's thread closed, q4 answered");
	assert.deepEqual([...supersededOf(events)].sort(), ["q1", "q3"], "an answered question stands");
	const reopened: KatyEvent = { kind: "thread", id: "r3", at: "2026-01-01T00:00:09Z", thread: "q3", action: "reopened", by: "pilot", user: "pilot" };
	assert.deepEqual(openDecidesOf([...events, reopened]).map((d) => d.id), ["q2", "q5"], "dismissed stays dismissed when its thread reopens");
	assert.deepEqual(openDecidesOf(events.slice(0, 7).concat(reopened)).map((d) => d.id), ["q2", "q3", "q5"], "without the dismiss it would wait");
});

test("retryBusy retries a file Windows holds busy, then succeeds", async () => {
	let calls = 0;
	const value = await retryBusy(async () => {
		calls++;
		if (calls < 3) throw fail("EPERM");
		return "ok";
	}, 8, 1);
	assert.equal(value, "ok");
	assert.equal(calls, 3);
});

test("retryBusy gives up after its tries and passes other errors at once", async () => {
	let calls = 0;
	await assert.rejects(retryBusy(async () => { calls++; throw fail("EBUSY"); }, 3, 1), /EBUSY/);
	assert.equal(calls, 3);
	calls = 0;
	await assert.rejects(retryBusy(async () => { calls++; throw fail("ENOENT"); }, 3, 1), /ENOENT/);
	assert.equal(calls, 1);
});

test("deriveTitle names a thread from its text's first sentence: markdown stripped, clipped on a word boundary (katy-thread-titles)", async () => {
	const { deriveTitle, DERIVED_TITLE_MAX } = await import("./channel.ts");
	assert.equal(deriveTitle("PR #12 is green. Merge it when you're ready."), "PR #12 is green");
	assert.equal(deriveTitle("Ready to land?\nIt has two commits."), "Ready to land?");
	assert.equal(deriveTitle("## **Status** of `katy:say`\n\nMore below."), "Status of katy:say");
	assert.equal(deriveTitle("- See [PR 66](https://github.com/KnowBoss/nosedive-katy/pull/66) and _its_ proof"), "See PR 66 and its proof");
	assert.equal(deriveTitle("> quoted *note*: keep snake_case_names"), "quoted note: keep snake_case_names");
	assert.equal(deriveTitle("```sh\nnpm test\n```\nTests pass on main."), "Tests pass on main", "a code block is skipped");
	assert.equal(deriveTitle("```\nnpm test\n```"), "npm test", "all code: its code");
	assert.equal(deriveTitle("v1.2.3 is out"), "v1.2.3 is out", "a dot inside a word ends no sentence");
	const long = deriveTitle("My fault: when I start a new thread with a plain message, I haven't been giving it a title.")!;
	assert.equal(long, "My fault: when I start a new thread with a plain message…");
	assert.ok(long.length <= DERIVED_TITLE_MAX);
	const word = deriveTitle("x".repeat(200))!;
	assert.equal(word.length, DERIVED_TITLE_MAX, "one long word is cut hard");
	assert.equal(deriveTitle("---\n\n***"), undefined, "no words, no title");
	assert.equal(deriveTitle("Привет, мир. Второе."), "Привет, мир", "a word in any script names it");
	assert.equal(deriveTitle("部署完成了"), "部署完成了");
	assert.equal(deriveTitle("🎉🎉"), "🎉🎉", "an emoji alone names it too");
	// Clipped by code points: an emoji at the cut is kept whole or dropped, never split into a lone surrogate.
	for (let pad = 50; pad <= 62; pad++) {
		const clipped = deriveTitle(`${"a".repeat(pad)}${"😀".repeat(20)}`)!;
		assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(clipped), `no lone surrogate at pad ${pad}`);
		assert.ok(Array.from(clipped).length <= DERIVED_TITLE_MAX);
	}
	assert.equal(deriveTitle("😀".repeat(80)), `${"😀".repeat(DERIVED_TITLE_MAX - 1)}…`);
});

/** plainLine as it was, every step a regex: what the linear link scans must agree with. */
const regexPlainLine = (line: string) =>
	line
		.replace(/^\s*(?:#{1,6}\s+|>\s?)*/, "")
		.replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "")
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/<(https?:\/\/[^>\s]+)>/g, "$1")
		.replace(/`+([^`]*)`+/g, "$1")
		.replace(/(\*\*|__|~~)(.+?)\1/g, "$2")
		.replace(/(^|[^\w*])\*(?!\s)([^*]+?)\*(?!\w)/g, "$1$2")
		.replace(/(^|\W)_(?!\s)([^_]+?)_(?!\w)/g, "$1$2")
		.replace(/\s+/g, " ")
		.trim();

test("a thread's title is derived as the old regexes derived it: links, autolinks and trailing punctuation, on real lines and fuzz", async () => {
	const { plainLine, trimEndOf } = await import("./channel.ts");
	const corpus = [
		"- See [PR 66](https://github.com/KnowBoss/nosedive-katy/pull/66) and _its_ proof", "![logo](a.png) then [x](y) and [z]", "[a [b](c)", "[a](b", "[a]c(d)", "!![a](b)", "[]()", "[a](b)[c](d)!",
		"see <https://example.com/x> and <http://a.b>", "<http://a <https://b>", "<http://>", "<https://a b>", "<http://a<http://b>", "<ftp://a>", "<<http://a>>", "a <http://a b>",
		"# [Title](u) <https://x>.", "plain text", "", "[", "<", "]", ")",
	];
	for (const line of corpus) assert.equal(plainLine(line), regexPlainLine(line), JSON.stringify(line));
	let seed = 178;
	const random = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
	const pieces = ["[", "]", "](", "(", ")", "!", "<", ">", "<http://", "https://", "a", " ", "\t", "`", "*", "_", "#", "."];
	for (let n = 0; n < 5000; n++) {
		let line = "";
		const length = 1 + Math.floor(random() * 30);
		for (let p = 0; p < length; p++) line += pieces[Math.floor(random() * pieces.length)];
		assert.equal(plainLine(line), regexPlainLine(line), JSON.stringify(line));
	}
	for (const text of ["a.,;: ", "a", "", " ,.", "a  .", "a.,b,,", "a!,"]) assert.equal(trimEndOf(text, /[\s.,;:]/), text.replace(/[\s.,;:]+$/, ""), JSON.stringify(text));
});

test("deriving a title stays linear: 200 KB of [, [a](, <http://, or commas before a letter takes under a second", async () => {
	const { deriveTitle } = await import("./channel.ts");
	const size = 200_000;
	for (const text of ["[".repeat(size), "[a](".repeat(size / 4), "<http://".repeat(size / 8), `a${",".repeat(size)}x`, `a${".".repeat(size)}x`, `a${" ;".repeat(size / 2)}x`]) {
		const start = Date.now();
		deriveTitle(text);
		const took = Date.now() - start;
		assert.ok(took < 1000, `${JSON.stringify(text.slice(0, 24))}… took ${took} ms`);
	}
});
