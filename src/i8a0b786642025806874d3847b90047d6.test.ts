import assert from "node:assert/strict";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { cardApp, makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i8a0b786642025806874d3847b90047d6 as wait } from "./i8a0b786642025806874d3847b90047d6.ts";

test("approval-wait <approval> [--timeout <seconds>]", async () => {
	const hero = makeHero();
	const app = cardApp(hero, "brij");
	const card = (await runCommand("approval-request", { tool: "Read", cwd: hero, input: { file_path: "/etc/hosts" } }, { cwd: hero })).approval as { id: string };
	// No answer within the timeout: the card as it is, still pending.
	assert.equal((await runImpl(wait, hero, { approval: card.id, timeout: "0" })).json.approval.state, "pending");
	const waiting = runImpl(wait, hero, { approval: card.id, timeout: "5" });
	await runCommand("approval-decide", { approval: card.id, outcome: "allow", pilot: "test-pilot" }, { cwd: hero, writer: { rpc: { app: "brij" } }, approvalSigner: app });
	const { json } = await waiting;
	assert.deepEqual([json.approval.state, json.approval.by], ["allow", "test-pilot"]);
	assert.equal((await runImpl(wait, hero, { approval: "01a27660-0000-7000-8000-000000000000" })).json.code, "missing");
	assert.equal((await runImpl(wait, hero, { approval: card.id, timeout: "soon" })).json.code, "invalid");
});
