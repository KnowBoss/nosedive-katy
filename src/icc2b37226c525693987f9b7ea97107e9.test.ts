import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { icc2b37226c525693987f9b7ea97107e9 as impl } from "./icc2b37226c525693987f9b7ea97107e9.ts";

test("rules <session> [--confirm <id>...]", async () => {
	const hero = makeHero();
	writeFileSync(join(hero, "KATY.md"), "- **Tone**: be friendly.\n");
	mkdirSync(join(hero, ".nosedive", "local"), { recursive: true });
	writeFileSync(join(hero, ".nosedive", "local", "KATY.md"), "- **Tone**: dry.\n");
	await runCommand("connect", { session: "s1", harness: "codex" }, { cwd: hero });
	const [rule] = ((await runCommand("onboard", { session: "s1" }, { cwd: hero })).katyRules as { conflicts: { id: string }[] }).conflicts;
	const { json, failed } = await runImpl(impl, hero, { session: "s1", confirm: [rule!.id, "nope"] });
	assert.equal(failed, false, json.error);
	assert.deepEqual([json.confirmed, json.unknown, json.open], [[rule!.id], ["nope"], []]);
	assert.match(json.signoff.digest, /^[0-9a-f]{16}$/);
	assert.equal(json.signoff.trailer, `Nosedive-Katy: ${json.signoff.digest}`);
	assert.equal((await runImpl(impl, hero, { session: "s2" })).json.code, "taken-over", "only the session holding katy");
});
