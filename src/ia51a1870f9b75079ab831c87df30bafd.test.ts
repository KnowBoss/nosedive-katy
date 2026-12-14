import assert from "node:assert/strict";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { appToken, makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ia51a1870f9b75079ab831c87df30bafd as decide } from "./ia51a1870f9b75079ab831c87df30bafd.ts";

test("approval-decide <approval> <outcome> [--pilot <user>] [--via <app>]", async () => {
	const hero = makeHero();
	const token = appToken(hero, "brij");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5", mode: "hook" }, { cwd: hero });
	const card = (await runCommand("approval-request", { tool: "Bash", cwd: hero, input: { command: "git push origin main" }, session: "s1" }, { cwd: hero })).approval as { id: string };
	// Not from the CLI: katy's own session, a token, nobody.
	for (const [env, code] of [[{ KATY_SESSION: "s1", KATY_TOKEN: undefined }, "not-app"], [{ KATY_SESSION: undefined, KATY_TOKEN: token }, "not-app"], [{ KATY_SESSION: undefined, KATY_TOKEN: undefined }, "not-katy"]] as const) {
		const { json, failed } = await runImpl(decide, hero, { approval: card.id, outcome: "allow" }, env);
		assert.equal(failed, true);
		assert.equal(json.code, code);
	}
	// The app's own rpc (in process here): decided, and recorded for katy.
	const done = await runCommand("approval-decide", { approval: card.id, outcome: "deny", pilot: "test-pilot", via: "brij" }, { cwd: hero, writer: { rpc: { app: "nobody" } } }).catch((error: { code?: string }) => error.code);
	assert.equal(done, "not-katy", "an rpc that doesn't hold its app's slot can't");
	const decided = await runCommand("approval-decide", { approval: card.id, outcome: "deny", pilot: "test-pilot", via: "brij" }, { cwd: hero });
	assert.deepEqual([(decided.approval as { state: string }).state, (decided.approval as { by: string }).by], ["deny", "test-pilot"]);
	const inbound = (await runCommand("wait", { session: "s1", timeout: 0 }, { cwd: hero })).inbound as Record<string, unknown>[];
	assert.ok(inbound.some((item) => item.kind === "approval" && item.approval === card.id && item.outcome === "deny" && item.command === "git push origin main"));
	await assert.rejects(runCommand("approval-decide", { approval: card.id, outcome: "allow" }, { cwd: hero }), { code: "already" });
	await assert.rejects(runCommand("approval-decide", { approval: card.id, outcome: "maybe" }, { cwd: hero }), { code: "invalid" });
});
