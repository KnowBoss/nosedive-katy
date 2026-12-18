import assert from "node:assert/strict";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { cardApp, makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i3715dbba8eeb5f80937964a2eedde2ce as read } from "./i3715dbba8eeb5f80937964a2eedde2ce.ts";

test("approval-review", async () => {
	const hero = makeHero();
	cardApp(hero, "brij");
	// On by default; open to anyone, katy's session or not.
	assert.deepEqual((await runImpl(read, hero, {}, { KATY_SESSION: undefined, KATY_TOKEN: undefined })).json, { ok: true, approvalReview: { on: true, pending: [] } });
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5", mode: "hook" }, { cwd: hero });
	const card = (await runCommand("approval-request", { tool: "Bash", cwd: hero, input: { command: "git push origin main" }, session: "s1" }, { cwd: hero })).approval as { id: string; expiresAt: string };
	// Each card brij shows, reviewed once katy recommended on it; status carries the same.
	const before = (await runImpl(read, hero)).json;
	assert.deepEqual(before.approvalReview, { on: true, pending: [{ approval: card.id, expiresAt: card.expiresAt, reviewed: false, recommendation: null }] });
	await runCommand("approval-recommend", { session: "s1", approval: card.id, recommendation: "ask", reason: "Pushes to main." }, { cwd: hero });
	const after = (await runImpl(read, hero)).json;
	assert.deepEqual(after.approvalReview.pending, [{ approval: card.id, expiresAt: card.expiresAt, reviewed: true, recommendation: "ask" }]);
	assert.deepEqual((await runCommand("status", {}, { cwd: hero })).approvalReview, after.approvalReview);
});
