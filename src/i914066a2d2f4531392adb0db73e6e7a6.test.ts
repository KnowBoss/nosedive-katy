import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i914066a2d2f4531392adb0db73e6e7a6 as impl } from "./i914066a2d2f4531392adb0db73e6e7a6.ts";

test("signoff <digest>", async () => {
	const hero = makeHero();
	await runCommand("connect", { session: "s1", harness: "codex" }, { cwd: hero });
	const { signoff } = (await runCommand("rules", { session: "s1" }, { cwd: hero })) as { signoff: { digest: string; trailer: string; session: string } };
	// The trailer a commit carries parses as a git trailer, beside the DCO's Signed-off-by, and its digest names the record.
	const message = `feat(x): y\n\nBody.\n\nSigned-off-by: Test Pilot <test-pilot@example.com>\n${signoff.trailer}\n`;
	const parsed = spawnSync("git", ["interpret-trailers", "--parse"], { input: message, encoding: "utf8" }).stdout;
	assert.equal(parsed, `Signed-off-by: Test Pilot <test-pilot@example.com>\nNosedive-Katy: ${signoff.digest}\n`);
	const { json, failed } = await runImpl(impl, hero, { digest: signoff.digest });
	assert.equal(failed, false, json.error);
	assert.deepEqual([json.signoff.digest, json.signoff.session], [signoff.digest, "s1"]);
	assert.equal((await runImpl(impl, hero, { digest: "0000000000000000" })).json.code, "missing");
	assert.equal((await runImpl(impl, hero, { digest: "nope" })).json.code, "invalid");
});
