import assert from "node:assert/strict";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { makeHero, runImpl, startApp } from "../lib/katy/test-hero.ts";
import { i6219bfa2b86b593ca7bfdaacdcfea225 as impl } from "./i6219bfa2b86b593ca7bfdaacdcfea225.ts";

test("pr <session> --reviews [--dry-run]", async () => {
	const hero = makeHero();
	startApp(hero);
	await runCommand("connect", { session: "s1", harness: "codex", mode: "hook" }, { cwd: hero });
	// Only katy's own session asks the pilot about reviews: another session naming katy's is refused before gh is run.
	const r = await runImpl(impl, hero, { session: "s1", reviews: true }, { KATY_SESSION: "s2", KATY_TOKEN: undefined });
	assert.deepEqual([r.failed, r.json.ok, r.json.code], [true, false, "not-katy"]);
});
