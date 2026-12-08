import assert from "node:assert/strict";
import { test } from "node:test";
import { retryBusy } from "./channel.ts";

function fail(code: string) {
	return Object.assign(new Error(code), { code });
}

test("retryBusy retries a file Windows holds busy, then succeeds", async () => {
	let calls = 0;
	const value = await retryBusy(async () => {
		calls++;
		if (calls < 3) throw fail("EPERM");
		return "ok";
	}, 8, 1);
	assert.equal(value, "ok");
	assert.equal(calls, 3);
});

test("retryBusy gives up after its tries and passes other errors at once", async () => {
	let calls = 0;
	await assert.rejects(retryBusy(async () => { calls++; throw fail("EBUSY"); }, 3, 1), /EBUSY/);
	assert.equal(calls, 3);
	calls = 0;
	await assert.rejects(retryBusy(async () => { calls++; throw fail("ENOENT"); }, 3, 1), /ENOENT/);
	assert.equal(calls, 1);
});
