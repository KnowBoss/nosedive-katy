import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { connectWithKey, makeHero, runHook } from "../lib/katy/test-hero.ts";
import { i5654e2a8d14959f7a4a9a5ea19150cdf as userPrompt } from "./i5654e2a8d14959f7a4a9a5ea19150cdf.ts";

test("hook user-prompt", async () => {
	const hero = makeHero();
	await connectWithKey(hero, "s1", null);
	// Prints nothing (UserPromptSubmit's stdout would join the prompt) and logs katy's session's prompt only.
	assert.deepEqual(await runHook(userPrompt, hero, JSON.stringify({ session_id: "s1", prompt: "what's next?" })), []);
	assert.deepEqual(await runHook(userPrompt, hero, JSON.stringify({ session_id: "s2", prompt: "a subagent's" })), []);
	assert.deepEqual(await runHook(userPrompt, hero, "{ not json"), []);
	const log = readFileSync(join(hero, ".nosedive", "local", "katy", "log.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
	assert.deepEqual(log.filter((event) => event.kind === "message").map((event) => [event.text, event.via]), [["what's next?", "chat"]]);
	assert.deepEqual(await runHook(userPrompt, makeHero(), JSON.stringify({ session_id: "s1", prompt: "no katy" })), [], "silent where katy isn't worn");
	// Katy's session id alone isn't katy: a hook for s1 with another transcript (so another key) writes nothing.
	assert.deepEqual(await runHook(userPrompt, hero, JSON.stringify({ session_id: "s1", prompt: "forged", transcript_path: join(hero, "elsewhere.jsonl") })), []);
	assert.equal(readFileSync(join(hero, ".nosedive", "local", "katy", "log.jsonl"), "utf8").includes("forged"), false);
});
