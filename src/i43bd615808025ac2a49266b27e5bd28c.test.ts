import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { makeHero } from "../lib/katy/test-hero.ts";

// The CLI impl fetches https://zerostar.io; this test injects the fetcher (no network), through the command it runs.
test("zerostars --refresh", async () => {
	const hero = makeHero();
	const id = "00000000-0000-7000-8000-0000000000a1";
	const site: Record<string, string> = {
		"https://zerostar.io/": `<a href="kb/${id}.html">one</a>`,
		[`https://zerostar.io/kb/${id}.md`]: `---\nkind: memo\nid: ${id}\nname: one\ngist: "the first"\n---\n\n# One\n\nIts text.\n`,
	};
	const fetcher = (async (url: string) => (site[url] ? new Response(site[url]) : new Response("", { status: 404 }))) as typeof fetch;
	const env = { cwd: hero, env: { ...process.env, NOSEDIVE_HERO: "" }, fetch: fetcher, now: () => Date.parse("2026-12-19T00:00:00Z") };
	const done = await runCommand("zerostars", { refresh: true }, env);
	assert.deepEqual(done.vendored, { source: "https://zerostar.io", refreshed: "2026-12-19T00:00:00.000Z", ids: [id] });
	assert.deepEqual([done.added, done.dropped, done.dir], [[id], [], ".nosedive/zerostars"]);
	assert.ok(existsSync(join(hero, ".nosedive", "zerostars", `${id}.md`)));
	// An index listing none fails, leaving the copy.
	site["https://zerostar.io/"] = "<p>nothing</p>";
	await assert.rejects(runCommand("zerostars", { refresh: true }, env), (e: { code?: string }) => e.code === "refresh-failed");
	assert.ok(existsSync(join(hero, ".nosedive", "zerostars", `${id}.md`)));
});
