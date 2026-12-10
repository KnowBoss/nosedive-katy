import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { runCommand } from "../lib/katy/commands.ts";
import { i6bbfe1f49ad855dcb0ac94d1ea9e30f9 as close } from "./i6bbfe1f49ad855dcb0ac94d1ea9e30f9.ts";

test("build close <id> [--reason <reason>]", async () => {
	const hero = makeHero();
	const { id } = (await runCommand("build", { step: "start", thing: "x" }, { cwd: hero })).build as { id: string };
	const { json } = await runImpl(close, hero, { id, reason: "merged" });
	assert.deepEqual([json.build.status, json.build.closed.reason], ["done", "merged"]);
	const after = await runCommand("build", { step: "note", id, what: "log", text: "late" }, { cwd: hero }).catch((error: { code: string }) => error.code);
	assert.equal(after, "closed");
});
