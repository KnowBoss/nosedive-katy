import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { runCommand } from "../lib/katy/commands.ts";
import { iea52d00fff965293b6930a2da929df16 as show } from "./iea52d00fff965293b6930a2da929df16.ts";

test("build show <id>", async () => {
	const hero = makeHero();
	const { id } = (await runCommand("build", { step: "start", thing: "a hello action" }, { cwd: hero })).build as { id: string };
	await runCommand("build", { step: "note", id, what: "pr", text: "https://github.com/o/r/pull/1", state: "draft" }, { cwd: hero });
	const { json } = await runImpl(show, hero, { id });
	assert.equal(json.build.prs[0].state, "draft");
	assert.match(json.text, /PRs:\n- https:\/\/github.com\/o\/r\/pull\/1: draft; Proof: none; check: none/);
	assert.equal((await runImpl(show, hero, { id: "nope" })).json.code, "missing");
	assert.equal((await runImpl(show, hero, { id: "../x" })).json.code, "missing");
});
