import assert from "node:assert/strict";
import { test } from "node:test";
import { retryBusy } from "./channel.ts";

function fail(code: string) {
	return Object.assign(new Error(code), { code });
}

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
