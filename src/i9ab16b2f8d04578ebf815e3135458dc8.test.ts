import assert from "node:assert/strict";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { cardApp, makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i9ab16b2f8d04578ebf815e3135458dc8 as wait } from "./i9ab16b2f8d04578ebf815e3135458dc8.ts";

test("approval-wait <approval> --digest <digest> --expires-at <time> [--key-id <key>] [--timeout <seconds>]", async () => {
	const hero = makeHero();
	const app = cardApp(hero, "brij");
	const made = await runCommand("approval-request", { tool: "Read", cwd: hero, input: { file_path: "/etc/hosts" } }, { cwd: hero });
	const card = made.approval as { id: string };
	const expect = made.expect as { digest: string; expiresAt: string; keyId: string };
	const args = (extra: Record<string, string> = {}) => ({ approval: card.id, digest: expect.digest, "expires-at": expect.expiresAt, "key-id": expect.keyId, ...extra });
	// No answer within the timeout: the card as it is, still pending.
	assert.equal((await runImpl(wait, hero, args({ timeout: "0" }))).json.approval.state, "pending");
	const waiting = runImpl(wait, hero, args({ timeout: "5" }));
	await runCommand("approval-decide", { approval: card.id, outcome: "allow", pilot: "test-pilot" }, { cwd: hero, writer: { rpc: { app: "brij" } }, approvalSigner: app });
	const { json } = await waiting;
	assert.deepEqual([json.approval.state, json.approval.by], ["allow", "test-pilot"]);
	// What approval-request answered decides, not the file: another digest, expiry or key is no decision.
	assert.equal((await runImpl(wait, hero, args({ digest: "0".repeat(64), timeout: "0" }))).json.approval.state, "pending", "another call");
	assert.equal((await runImpl(wait, hero, args({ "expires-at": new Date(Date.parse(expect.expiresAt) + 1000).toISOString(), timeout: "0" }))).json.approval.state, "pending", "another expiry");
	assert.equal((await runImpl(wait, hero, args({ "key-id": "f".repeat(64), timeout: "0" }))).json.approval.state, "pending", "another key");
	assert.equal((await runImpl(wait, hero, { ...args(), approval: "01a27660-0000-7000-8000-000000000000" })).json.code, "missing");
	assert.equal((await runImpl(wait, hero, args({ timeout: "soon" }))).json.code, "invalid");
	assert.equal((await runImpl(wait, hero, args({ digest: "x" }))).json.code, "invalid");
});
