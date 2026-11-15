import assert from "node:assert/strict";
import { test } from "node:test";
import { createInstances, IDLE_MS, type RunningInstance } from "./i01a1dfe288117e21887d89e1d35a9f0d.ts";

/** A start that makes stand-in instances: it counts, can be slowed or failed, and lets a test end an instance as if it died. */
function stand() {
	const state = { started: [] as string[], stopped: [] as string[], ends: new Map<string, () => void>(), release: undefined as (() => void) | undefined, fail: false };
	const start = async (key: string): Promise<RunningInstance> => {
		state.started.push(key);
		if (state.release) await new Promise<void>((resolve) => (state.release = resolve));
		if (state.fail) throw new Error("it would not start");
		let end!: () => void;
		const exited = new Promise<void>((resolve) => (end = resolve));
		const port = 40000 + state.started.length;
		state.ends.set(`${key}:${port}`, end);
		return {
			port,
			exited,
			stop: async () => {
				state.stopped.push(key);
				end();
			},
		};
	};
	return { state, start };
}

function clock() {
	let at = 1_000_000;
	return { now: () => at, advance: (ms: number) => void (at += ms) };
}

test("two requests for one key start one instance, and a start that failed is tried again", async () => {
	const { state, start } = stand();
	const instances = createInstances(start);
	state.release = () => undefined;
	const first = instances.port("alice");
	const second = instances.port("alice");
	await Promise.resolve();
	state.release!();
	assert.equal(await first, await second);
	assert.deepEqual(state.started, ["alice"], "one start for two requests");
	assert.equal(await instances.port("alice"), await first, "and none for a later one");
	assert.equal(instances.running("alice"), await first);
	assert.equal(instances.running("bob"), undefined, "running never starts one");
	assert.deepEqual(state.started, ["alice"]);

	state.fail = true;
	state.release = undefined;
	await assert.rejects(instances.port("bob"), /it would not start/);
	assert.equal(instances.running("bob"), undefined);
	state.fail = false;
	assert.ok(await instances.port("bob"), "the next request starts it again");
	assert.deepEqual(state.started, ["alice", "bob", "bob"]);
});

test("an idle instance is stopped, the guest's never is, and the next request starts it again", async () => {
	const time = clock();
	const { state, start } = stand();
	const lines: string[] = [];
	const instances = createInstances(start, { now: time.now, keepAlive: (key) => key === "guest", log: (line) => lines.push(line) });
	await instances.port("guest");
	const first = await instances.port("alice");
	time.advance(IDLE_MS - 1000);
	assert.deepEqual(await instances.sweep(), [], "not yet idle");
	await instances.port("alice");
	time.advance(IDLE_MS - 1000);
	assert.deepEqual(await instances.sweep(), [], "use starts the time again");
	time.advance(1000);
	assert.deepEqual(await instances.sweep(), ["alice"], "thirty minutes unused");
	assert.deepEqual(state.stopped, ["alice"]);
	assert.equal(instances.running("alice"), undefined);
	assert.equal(instances.running("guest") !== undefined, true, "the guest stays up");
	time.advance(IDLE_MS * 10);
	assert.deepEqual(await instances.sweep(), [], "however long it is unused");
	const second = await instances.port("alice");
	assert.notEqual(second, first, "started again");
	assert.deepEqual(state.started, ["guest", "alice", "alice"]);
	assert.deepEqual(lines.map((line) => line.replace(/127\.0\.0\.1:\d+/, "<address>")), [
		"katy: started OpenCode for guest on <address>",
		"katy: started OpenCode for alice on <address>",
		"katy: stopped OpenCode for alice (idle)",
		"katy: started OpenCode for alice on <address>",
	]);
});

test("a request in flight keeps its instance up, and what ends it counts as use", async () => {
	const time = clock();
	const { state, start } = stand();
	const instances = createInstances(start, { now: time.now });
	await instances.port("alice");
	const end = instances.begin("alice");
	time.advance(IDLE_MS * 3);
	assert.deepEqual(await instances.sweep(), [], "an answer still being made is not idleness");
	end();
	time.advance(IDLE_MS - 1);
	assert.deepEqual(await instances.sweep(), []);
	time.advance(1);
	assert.deepEqual(await instances.sweep(), ["alice"]);
	assert.deepEqual(state.stopped, ["alice"]);
});

test("an instance that dies by itself is started again by the next request; one stopped here is not said to have died", async () => {
	const { state, start } = stand();
	const lines: string[] = [];
	const instances = createInstances(start, { log: (line) => lines.push(line) });
	const first = await instances.port("alice");
	state.ends.get(`alice:${first}`)!();
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(instances.running("alice"), undefined, "it is forgotten");
	assert.match(lines.at(-1)!, /OpenCode for alice ended by itself/);
	const second = await instances.port("alice");
	assert.notEqual(second, first);
	assert.deepEqual(state.started, ["alice", "alice"]);

	await instances.sweep();
	const count = lines.length;
	await instances.stopAll();
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(lines.slice(count), ["katy: stopped OpenCode for alice (katy is stopping)"], "no death is reported for an orderly stop");
});

test("stopping stops every instance, one still starting included, and no more are started", async () => {
	const { state, start } = stand();
	const instances = createInstances(start);
	await instances.port("guest");
	await instances.port("alice");
	state.release = () => undefined;
	const starting = instances.port("bob");
	await Promise.resolve();
	const stopping = instances.stopAll();
	state.release!();
	await stopping;
	await starting.catch(() => undefined);
	assert.deepEqual([...state.stopped].sort(), ["alice", "bob", "guest"]);
	await assert.rejects(instances.port("carol"), /katy is stopping/);
	assert.deepEqual(state.started.includes("carol"), false);
});
