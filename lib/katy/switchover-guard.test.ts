import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { SCRIPTED } from "./channel.ts";
import { runCommand } from "./commands.ts";
import { createEffort } from "./efforts.ts";
import { serveRpc } from "./rpc.ts";
import { startApp } from "./test-hero.ts";
import { sh, team } from "./test-team.ts";

// refuse-writes x the effort switchover: while katy is claimed, an effort-switch over a running app's named rpc runs, its
// scripted notes included; over an unnamed rpc it is refused before any thread opens.

async function rpcSwitch(main: string, app?: string) {
	const input = new PassThrough();
	const output = new PassThrough();
	const lines: Record<string, any>[] = [];
	let buffer = "";
	output.on("data", (chunk: Buffer) => {
		buffer += chunk.toString();
		const parts = buffer.split("\n");
		buffer = parts.pop()!;
		for (const part of parts) if (part) lines.push(JSON.parse(part));
	});
	const hold = setInterval(() => undefined, 1_000);
	const done = serveRpc(input, output, { cwd: main }, app ? { app } : {});
	while (!lines.some((l) => l.event === "ready")) await new Promise((r) => setTimeout(r, 20));
	input.write(`${JSON.stringify({ id: 1, method: "effort-switch", params: { to: "alpha", pilot: "test-pilot", via: "brij" } })}\n`);
	const deadline = Date.now() + 15_000;
	while (!lines.some((l) => (l.id === 1 && !l.ok) || (l.event === "effort-switch" && l.state !== "preparing")) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
	input.end();
	await done;
	clearInterval(hold);
	return lines;
}

test("claimed katy: brij's named rpc switches effort, scripted notes and all; an unnamed rpc is refused before any thread", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: o.main });
		const stray = await rpcSwitch(o.main);
		assert.equal(stray.find((l) => l.id === 1)!.code, "not-katy");
		assert.equal(((await runCommand("thread", {}, { cwd: o.main })).threads as { title?: string }[]).some((x) => x.title === "Switching to alpha"), false);
		startApp(o.main);
		const lines = await rpcSwitch(o.main, "brij");
		const answer = lines.find((l) => l.id === 1)!;
		assert.equal(answer.ok, true, answer.error);
		assert.equal(lines.find((l) => l.event === "effort-switch" && l.state !== "preparing")!.state, "ready");
		const { items } = (await runCommand("thread", {}, { cwd: o.main })) as { items: { kind: string; thread?: string; session?: string; text?: string }[] };
		const notes = items.filter((i) => i.kind === "message" && i.thread === answer.result.thread);
		assert.equal(notes.length, 2, "stand by, then ready");
		assert.ok(notes.every((n) => n.session === undefined || n.session === SCRIPTED));
	} finally {
		t.done();
	}
});

test("claimed katy: katy:effort <name> from a stray process is refused before any thread; katy's session (KATY_SESSION) switches", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: o.main });
		const stray = await runCommand("effort", { name: "alpha" }, { cwd: o.main, writer: {} }).then(() => "ok", (e: { code?: string }) => e.code);
		assert.equal(stray, "not-katy");
		assert.equal(((await runCommand("thread", {}, { cwd: o.main })).threads as { title?: string }[]).some((x) => x.title === "Switching to alpha"), false);
		const own = await runCommand("effort", { name: "alpha" }, { cwd: o.main, writer: { session: "s1" } });
		assert.deepEqual([own.state, own.branch], ["ready", "alpha"]);
	} finally {
		t.done();
	}
});

test("the pilot's stop: katy:effort <name> and a shell's effort-switch are refused (stopped); the app's Switch stays the pilot's", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		await runCommand("presence", { presence: "stop", pilot: "test-pilot" }, { cwd: o.main });
		const code = (name: string, params: Record<string, unknown>, writer?: Record<string, unknown>) => runCommand(name, params, { cwd: o.main, ...(writer ? { writer } : {}) }).then(() => "ok", (e: { code?: string }) => e.code);
		assert.equal(await code("effort", { name: "alpha" }), "stopped");
		assert.equal(await code("effort-switch", { to: "alpha", pilot: "test-pilot" }, {}), "stopped");
		assert.equal(sh(o.main, "branch", "--show-current"), "main");
		startApp(o.main);
		assert.equal(await code("effort-switch", { to: "alpha", pilot: "test-pilot", via: "brij" }, { rpc: { app: "brij" } }), "ok");
	} finally {
		t.done();
	}
});
