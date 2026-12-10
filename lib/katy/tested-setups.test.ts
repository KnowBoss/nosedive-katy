import assert from "node:assert/strict";
import { test } from "node:test";
import { checkSetup, confirms, modelKey, TESTED_SETUPS } from "./tested-setups.ts";

test("the vendored list is Claude Code with Opus 5.5, today", () => {
	assert.deepEqual(TESTED_SETUPS, [{ harness: "claude-code", model: "opus 5.5" }]);
});

test("a model matches loosely: its id, its name, a provider prefix, a variant or a date suffix", () => {
	for (const name of ["claude-opus-5-5", "Opus 5.5", "opus-5.5", "claude-opus-5.5", "anthropic/claude-opus-5-5", "us.anthropic.claude-opus-5-5-v1:0", "claude-opus-5-5[1m]", "claude-opus-5-5-20261101", " OPUS 5.5 "]) {
		assert.equal(modelKey(name), "opus55", name);
		assert.equal(checkSetup("claude-code", name).tested, true, name);
	}
	for (const name of ["claude-opus-5", "claude-sonnet-5-5", "opus 5.50", "gpt-5.5", "claude-opus-5-5-fast"]) assert.equal(checkSetup("claude-code", name).tested, false, name);
});

test("an untested harness, an untested model or no model at all is untested, with the ask word for word", () => {
	assert.deepEqual(checkSetup("Claude", "claude-opus-5-5"), { tested: true, harness: "claude-code", model: "claude-opus-5-5", known: [{ harness: "claude-code", model: "opus 5.5" }] }, "`claude` is Claude Code");
	assert.equal(checkSetup("codex", "claude-opus-5-5").ask, "katy hasn't been tested on codex with claude-opus-5-5; things may break. Continue?");
	assert.equal(checkSetup("claude-code", "claude-sonnet-5-5").ask, "katy hasn't been tested on claude-code with claude-sonnet-5-5; things may break. Continue?");
	const none = checkSetup("claude-code", "");
	assert.deepEqual([none.tested, none.model, none.ask], [false, null, "katy hasn't been tested on claude-code with no model given; things may break. Continue?"]);
	assert.equal(checkSetup("", null).ask, "katy hasn't been tested on an unnamed harness with no model given; things may break. Continue?");
});

test("a yes holds for the setup it was given to, and no other", () => {
	const yes = { at: "2026-12-10T00:00:00.000Z", harness: "codex", model: "gpt-5.5" };
	assert.equal(confirms(yes, "codex", "GPT 5.5"), true);
	assert.equal(confirms(yes, "codex", "gpt-6"), false, "another model asks again");
	assert.equal(confirms(yes, "opencode", "gpt-5.5"), false, "another harness asks again");
	assert.equal(confirms(undefined, "codex", "gpt-5.5"), false);
});
