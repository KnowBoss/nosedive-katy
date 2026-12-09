import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i8dd547689ede5bf3b23efe3cf6b3a47e as impl } from "./i8dd547689ede5bf3b23efe3cf6b3a47e.ts";

test("signoff <digest> [--verify]", async () => {
	const hero = makeHero();
	await runCommand("connect", { session: "s1", harness: "codex" }, { cwd: hero });
	const { signoff } = (await runCommand("rules", { session: "s1" }, { cwd: hero })) as { signoff: { digest: string; trailer: string; session: string } };
	// The trailer a commit carries parses as a git trailer, beside the DCO's Signed-off-by, and its digest names the record.
	const message = `feat(x): y\n\nBody.\n\nSigned-off-by: Dan Stace <dstace@gmail.com>\n${signoff.trailer}\n`;
	const parsed = spawnSync("git", ["interpret-trailers", "--parse"], { input: message, encoding: "utf8" }).stdout;
	assert.equal(parsed, `Signed-off-by: Dan Stace <dstace@gmail.com>\nNosedive-Katy: ${signoff.digest}\n`);
	const { json, failed } = await runImpl(impl, hero, { digest: signoff.digest });
	assert.equal(failed, false, json.error);
	assert.deepEqual([json.signoff.digest, json.signoff.session], [signoff.digest, "s1"]);
	assert.equal((await runImpl(impl, hero, { digest: "0000000000000000" })).json.code, "missing");
	assert.equal((await runImpl(impl, hero, { digest: "nope" })).json.code, "invalid");
});
