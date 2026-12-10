import assert from "node:assert/strict";
import { test } from "node:test";
import { checkSetup, confirms, harnessKey, modelKey, TESTED_SETUPS } from "./tested-setups.ts";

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

test("an untested harness or model is untested, with the ask word for word; what the session didn't say is unknown, asked of it", () => {
	assert.deepEqual(checkSetup("Claude", "claude-opus-5-5"), { status: "tested", tested: true, harness: "claude-code", model: "claude-opus-5-5", known: [{ harness: "claude-code", model: "opus 5.5" }] }, "`claude` is Claude Code");
	assert.equal(checkSetup("codex", "claude-opus-5-5").ask, "katy hasn't been tested on codex with claude-opus-5-5; things may break. Continue?");
	assert.equal(checkSetup("claude-code", "claude-sonnet-5-5").ask, "katy hasn't been tested on claude-code with claude-sonnet-5-5; things may break. Continue?");
	const none = checkSetup("claude-code", "");
	assert.deepEqual([none.status, none.tested, none.model, none.ask], ["unknown", false, null, undefined], "a tested harness with no model: asked of the session, never the pilot");
	assert.match(none.hint!, /--model <the model id your harness runs you as>.*Don't ask the pilot/);
	for (const harness of ["", null, "unknown", "<harness>"]) assert.equal(checkSetup(harness, null).status, "unknown", String(harness));
	assert.equal(checkSetup("codex", null).ask, "katy hasn't been tested on codex with no model given; things may break. Continue?", "an untested harness is untested whatever the model");
});

test("a yes holds for the setup it was given to, and no other", () => {
	const yes = { at: "2026-12-10T00:00:00.000Z", harness: "codex", model: "gpt-5.5" };
	assert.equal(confirms(yes, "codex", "GPT 5.5"), true);
	assert.equal(confirms(yes, "codex", "gpt-6"), false, "another model asks again");
	assert.equal(confirms(yes, "opencode", "gpt-5.5"), false, "another harness asks again");
	assert.equal(confirms(undefined, "codex", "gpt-5.5"), false);
});

test("harness names and model aliases normalise: Claude Code's spellings, opus and a -latest id", () => {
	for (const name of ["claude-code", "Claude Code", "claude_code", "CLAUDE  CODE", "claude", " Claude "]) assert.equal(harnessKey(name), "claude-code", name);
	assert.equal(harnessKey("Open Code"), "open-code");
	for (const name of ["opus", "Opus", "claude-opus-5-5-latest", "opus-latest", "claude-opus-latest"]) {
		assert.equal(modelKey(name), "opus55", name);
		assert.equal(checkSetup("Claude Code", name).tested, true, name);
	}
	assert.equal(modelKey("sonnet"), "sonnet", "a family with no tested model stays as said");
	assert.equal(checkSetup("claude_code", "sonnet").status, "untested");
	assert.equal(confirms({ at: "x", harness: "Claude Code", model: "opus" }, "claude-code", "claude-opus-5-5"), true);
});
