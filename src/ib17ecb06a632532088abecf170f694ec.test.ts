import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { makeHero, runImpl, tempDir } from "../lib/katy/test-hero.ts";
import { ib17ecb06a632532088abecf170f694ec as status } from "./ib17ecb06a632532088abecf170f694ec.ts";

const FEAT = "01a29030-0000-7000-8000-0000000000f1";

test("delegate --status [<run>]", async () => {
	const hero = makeHero();
	const shell = { KATY_SESSION: undefined, KATY_TOKEN: undefined, NOSEDIVE_HERO: "" };
	assert.deepEqual((await runImpl(status, hero, { status: true }, shell)).json.runs, []);
	writeFileSync(join(hero, "kb", `${FEAT}.md`), `---\nkind: feat\nid: ${FEAT}\nname: tiny\ngist: "A feat"\n---\n\n# Tiny\n`);
	const tree = tempDir("katy-tree-");
	spawnSync("git", ["-C", tree, "init", "-q"]);
	// A run, its runner injected (never a real harness).
	const env = { cwd: hero, env: { ...process.env, ...shell }, delegate: { startRunner: () => process.pid, probe: async () => ({ ok: true, out: "" }) } };
	const { delegated } = await runCommand("delegate", { feat: FEAT, harness: "codex", tree }, env) as { delegated: { run: string } };
	const all = (await runImpl(status, hero, { status: true }, shell)).json;
	assert.deepEqual(all.runs.map((r: { run: string; state: string; harness: string }) => [r.run, r.state, r.harness]), [[delegated.run, "running", "codex"]]);
	const one = (await runImpl(status, hero, { status: true, run: delegated.run }, shell)).json;
	assert.equal(one.runs[0].feat.id, FEAT);
	const none = await runImpl(status, hero, { status: true, run: "nope" }, shell);
	assert.deepEqual([none.failed, none.json.code], [true, "no-run"]);
});
