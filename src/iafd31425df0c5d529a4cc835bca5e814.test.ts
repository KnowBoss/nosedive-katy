import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { iafd31425df0c5d529a4cc835bca5e814 as request } from "./iafd31425df0c5d529a4cc835bca5e814.ts";

test("approval-request <tool> --cwd <dir> [--input <json>] [--session <id>] [--agent-id <id>] [--agent-type <type>]", async () => {
	const hero = makeHero();
	const { json } = await runImpl(request, hero, { tool: "Bash", cwd: hero, input: JSON.stringify({ command: "git tag -d v1 && echo token=abc123def456" }) });
	assert.equal(json.ok, true);
	const card = json.approval;
	assert.equal(card.state, "pending");
	assert.equal(card.askRule, null);
	assert.equal(card.grade, null, "no grade unless the pilot grades");
	assert.equal(card.autoAt, null);
	assert.deepEqual(json.expect, { digest: card.digest, expiresAt: card.expiresAt, keyId: null }, "what approval-wait is given back; no brij, no key");
	assert.equal(card.command, "git tag -d v1 && echo token=<redacted>", "secrets are redacted");
	assert.deepEqual([card.via, card.askerShort, card.session, card.feat], ["command", "an unverified caller", null, null], "who asks is not taken from what a command is told");
	assert.ok(Date.parse(card.expiresAt) - Date.parse(card.at) === 300_000, "five minutes by default");
	assert.equal((await runImpl(request, hero, { tool: "Bash", cwd: hero, input: "[1]" })).json.code, "invalid");
	assert.equal((await runImpl(request, hero, { tool: "Bash", cwd: hero, input: JSON.stringify({ command: `echo ${"x".repeat(8001)}` }) })).json.code, "too-long", "a call a card wouldn't show all of");
});
