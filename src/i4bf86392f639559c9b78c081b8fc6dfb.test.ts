import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i4bf86392f639559c9b78c081b8fc6dfb as impl } from "./i4bf86392f639559c9b78c081b8fc6dfb.ts";

test("rules <session> --review <screen>", async () => {
	const hero = makeHero();
	writeFileSync(join(hero, "KATY.md"), "- **Tone**: be friendly.\n");
	mkdirSync(join(hero, ".nosedive", "local"), { recursive: true });
	writeFileSync(join(hero, ".nosedive", "local", "KATY.md"), "- **Tone**: dry.\n- **Emoji**: one at most.\n");
	await runCommand("connect", { session: "s1", harness: "codex" }, { cwd: hero });
	const { review, conflicts } = (await runCommand("onboard", { session: "s1" }, { cwd: hero })).katyRules as { review: { screens: { id: string }[] }; conflicts: { id: string }[] };
	const { json, failed } = await runImpl(impl, hero, { session: "s1", review: review.screens[0]!.id });
	assert.equal(failed, false, json.error);
	assert.deepEqual([json.confirmed, json.unknown, json.open], [conflicts.map((c) => c.id), [], []]);
	assert.match(json.signoff.digest, /^[0-9a-f]{16}$/);
	assert.deepEqual((await runImpl(impl, hero, { session: "s1", review: "0123456789abcdef" })).json.unknown, ["0123456789abcdef"]);
});
