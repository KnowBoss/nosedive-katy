import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { makeHero, runImpl, startApp } from "../lib/katy/test-hero.ts";
import { i4cb918d34a02558ea935849b39ae47fb as braindump } from "./i4cb918d34a02558ea935849b39ae47fb.ts";

test("braindump queues a pilot request for the next Katy session", async () => {
	const cwd = makeHero();
	startApp(cwd);
	const result = await runImpl(braindump, cwd);
	assert.equal(result.json.ok, true);
	assert.equal(result.json.brain, join(cwd, ".nosedive", "local", "BRAIN.md"));
	assert.equal(existsSync(join(cwd, ".nosedive", "local", "brain")), false);
	assert.equal(existsSync(join(cwd, ".nosedive", "local", "BRAIN.md")), false);
	await runCommand("connect", { session: "test-katy", mode: "hook" }, { cwd });
	const { inbound } = await runCommand("wait", { session: "test-katy", timeout: 0 }, { cwd });
	assert.deepEqual(inbound, [{ kind: "message", id: result.json.id, at: result.json.at, text: "braindump", threadEffort: null }]);
});
