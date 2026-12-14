import assert from "node:assert/strict";
import { test } from "node:test";
import { newSigner } from "../lib/katy/approvals.ts";
import { runCommand } from "../lib/katy/commands.ts";
import { appToken, cardApp, makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ia51a1870f9b75079ab831c87df30bafd as decide } from "./ia51a1870f9b75079ab831c87df30bafd.ts";

test("approval-decide <approval> <outcome> [--pilot <user>] [--via <app>]", async () => {
	const hero = makeHero();
	const app = cardApp(hero, "brij");
	const token = appToken(hero, "tokened");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5", mode: "hook" }, { cwd: hero });
	const card = (await runCommand("approval-request", { tool: "Bash", cwd: hero, input: { command: "rm -rf ~" }, session: "s1" }, { cwd: hero })).approval as { id: string; askerShort: string; via: string };
	assert.deepEqual([card.via, card.askerShort], ["command", "an unverified caller"], "a card made by a plain command names no asker it was told");
	// Not from the CLI: katy's own session, a token, nobody. None holds the key.
	for (const [env, code] of [[{ KATY_SESSION: "s1", KATY_TOKEN: undefined }, "not-app"], [{ KATY_SESSION: undefined, KATY_TOKEN: token }, "not-app"], [{ KATY_SESSION: undefined, KATY_TOKEN: undefined }, "not-katy"]] as const) {
		const { json, failed } = await runImpl(decide, hero, { approval: card.id, outcome: "allow" }, env);
		assert.equal(failed, true);
		assert.equal(json.code, code);
	}
	// A process that only runs `katy:rpc --app evil`: its own key, its own slot, but no running app behind it.
	const evil = cardApp(hero, "evil", { serve: false });
	await assert.rejects(runCommand("approval-decide", { approval: card.id, outcome: "allow" }, { cwd: hero, writer: { rpc: { app: "evil" } }, approvalSigner: evil }), (e: { code?: string }) => e.code === "not-app" || e.code === "not-katy");
	// Running, but its rpc's app pid isn't the one serve.json names; or no page open.
	const odd = cardApp(hero, "odd", { appPid: 1 });
	await assert.rejects(runCommand("approval-decide", { approval: card.id, outcome: "allow" }, { cwd: hero, writer: { rpc: { app: "odd" } }, approvalSigner: odd }), { code: "not-app" });
	const closed = cardApp(hero, "shut", { approvals: false });
	await assert.rejects(runCommand("approval-decide", { approval: card.id, outcome: "allow" }, { cwd: hero, writer: { rpc: { app: "shut" } }, approvalSigner: closed }), { code: "not-app" });
	// The real app with another key than its slot's.
	await assert.rejects(runCommand("approval-decide", { approval: card.id, outcome: "allow" }, { cwd: hero, writer: { rpc: { app: "brij" } }, approvalSigner: newSigner() }), { code: "not-app" });
	assert.equal(((await runCommand("approval-wait", { approval: card.id, timeout: 0 }, { cwd: hero })).approval as { state: string }).state, "pending", "nothing was decided");
	// The app's own rpc: decided, signed, and recorded for katy.
	const rpc = { cwd: hero, writer: { rpc: { app: "brij" } }, approvalSigner: app };
	const decided = await runCommand("approval-decide", { approval: card.id, outcome: "deny", pilot: "test-pilot", via: "brij" }, rpc);
	assert.deepEqual([(decided.approval as { state: string }).state, (decided.approval as { by: string }).by], ["deny", "test-pilot"]);
	const inbound = (await runCommand("wait", { session: "s1", timeout: 0 }, { cwd: hero })).inbound as Record<string, unknown>[];
	assert.ok(inbound.some((item) => item.kind === "approval" && item.approval === card.id && item.outcome === "deny" && item.command === "rm -rf ~"));
	await assert.rejects(runCommand("approval-decide", { approval: card.id, outcome: "allow" }, rpc), { code: "already" });
	await assert.rejects(runCommand("approval-decide", { approval: card.id, outcome: "maybe" }, rpc), { code: "invalid" });
});
