import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { serveRpc } from "../lib/katy/rpc.ts";
import { makeHero, startApp } from "../lib/katy/test-hero.ts";

test("rpc", async () => {
	const hero = makeHero();
	const input = new PassThrough();
	const output = new PassThrough();
	const lines: Record<string, any>[] = [];
	let buffer = "";
	const next = (pick: (line: Record<string, any>) => boolean) => new Promise<Record<string, any>>((resolve) => {
		const found = lines.find(pick);
		if (found) return resolve(found);
		const check = () => {
			const hit = lines.find(pick);
			if (hit) {
				output.off("data", check);
				resolve(hit);
			}
		};
		output.on("data", check);
	});
	output.on("data", (chunk: Buffer) => {
		buffer += chunk.toString();
		const parts = buffer.split("\n");
		buffer = parts.pop()!;
		for (const part of parts) if (part) lines.push(JSON.parse(part));
	});
	// A real stdin holds the event loop open; these streams do not.
	const hold = setInterval(() => undefined, 1_000);
	// An app's own named rpc, while the app runs: what writes once a session holds katy's claim.
	startApp(hero, "helm");
	const done = serveRpc(input, output, { cwd: hero }, { app: "helm" });
	const ready = await next((line) => line.event === "ready");
	assert.equal(ready.hero.name, "testhero");
	assert.ok(ready.commands.some((c: { name: string }) => c.name === "tell"));
	input.write(JSON.stringify({ id: 1, method: "connect", params: { session: "s1", harness: "claude-code" } }) + "\n");
	assert.equal((await next((line) => line.id === 1)).ok, true);
	input.write(JSON.stringify({ id: 2, method: "tell", params: { text: "hello katy", pilot: "test-pilot", via: "helm" } }) + "\n");
	const told = await next((line) => line.id === 2);
	assert.equal(told.ok, true);
	assert.match(told.result.id, /^[0-9a-f-]{36}$/, "a result's own id never clobbers the request's");
	await next((line) => line.event === "changed");
	input.write(JSON.stringify({ id: 3, method: "nope" }) + "\n");
	assert.equal((await next((line) => line.id === 3)).code, "unknown-command");
	input.write("not json\n");
	assert.equal((await next((line) => line.code === "parse")).ok, false);
	input.write(JSON.stringify({ id: 4, method: "thread" }) + "\n");
	const thread = await next((line) => line.id === 4);
	assert.equal(thread.result.items.at(-1).text, "hello katy");
	input.end();
	await done;
	clearInterval(hold);
});
