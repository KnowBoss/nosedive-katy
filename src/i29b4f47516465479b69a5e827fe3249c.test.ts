import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { makeHero, runHook } from "../lib/katy/test-hero.ts";
import { i29b4f47516465479b69a5e827fe3249c as stop } from "./i29b4f47516465479b69a5e827fe3249c.ts";

test("hook stop", async () => {
	const hero = makeHero();
	await runCommand("connect", { session: "s1", harness: "claude-code" }, { cwd: hero });
	const path = join(hero, "t.jsonl");
	writeFileSync(path, [
		{ type: "user", uuid: "u1", message: { role: "user", content: "what's next?" } },
		{ type: "assistant", uuid: "a1", message: { role: "assistant", content: [{ type: "tool_use", id: "t", name: "Bash", input: {} }] } },
		{ type: "user", uuid: "r1", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "x" }] } },
		{ type: "assistant", uuid: "a2", message: { role: "assistant", content: [{ type: "text", text: "The docs dive." }] } },
	].map((entry) => JSON.stringify(entry)).join("\n"));
	const input = JSON.stringify({ session_id: "s1", transcript_path: path });
	assert.deepEqual(await runHook(stop, hero, input), [], "prints nothing");
	assert.deepEqual(await runHook(stop, hero, input), [], "a replay");
	assert.deepEqual(await runHook(stop, hero, JSON.stringify({ session_id: "s2", transcript_path: path })), []);
	const log = readFileSync(join(hero, ".nosedive", "local", "katy", "log.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
	assert.deepEqual(log.filter((event) => event.kind === "message").map((event) => [event.from, event.text, event.via]), [["katy", "The docs dive.", "claude-code"]]);
});
