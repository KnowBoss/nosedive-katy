import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { SCRIPTED } from "./channel.ts";
import { isSwitch, runCommand } from "./commands.ts";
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

test("the pilot's Rest, once Safe to switch: katy:effort <name> and effort-switch switch (only the pilot's own state is pushed); --new and --retire stay refused", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		await createEffort(o, "beta");
		// Nothing runs: Rest's wind-down posts Safe to switch at once.
		const rest = (await runCommand("presence", { presence: "stop", pilot: "test-pilot" }, { cwd: o.main })) as { presence: { windDown?: { state: string } } };
		assert.equal(rest.presence.windDown?.state, "safe");
		const code = (name: string, params: Record<string, unknown>, writer?: Record<string, unknown>) => runCommand(name, params, { cwd: o.main, ...(writer ? { writer } : {}) }).then(() => "ok", (e: { code?: string }) => e.code);
		assert.equal(await code("effort", { new: "gamma" }), "stopped", "--new pushes a branch: still refused");
		assert.equal(await code("effort", { retire: "beta" }), "stopped", "--retire: still refused");
		assert.equal(await code("effort", { name: "alpha" }), "ok");
		assert.equal(sh(o.main, "branch", "--show-current"), "alpha");
		assert.equal(await code("effort-switch", { to: "beta", pilot: "test-pilot" }, {}), "ok");
		assert.equal(sh(o.main, "branch", "--show-current"), "beta");
		startApp(o.main);
		assert.equal(await code("effort-switch", { to: "alpha", pilot: "test-pilot", via: "brij" }, { rpc: { app: "brij" } }), "ok");
		// A name with --check, --assign or --into is no switch: still refused in Rest.
		assert.equal(await code("effort", { name: "alpha", check: "dive-x" }), "stopped");
		assert.equal(await code("effort", { name: "alpha", assign: "dash-x" }), "stopped");
		assert.equal(await code("effort", { name: "alpha", retire: "beta", into: "alpha" }), "stopped");
	} finally {
		t.done();
	}
});

test("isSwitch: only a bare effort <name>, or effort-switch; any other effort form is no switch", () => {
	assert.equal(isSwitch("effort-switch", { to: "alpha" }), true);
	assert.equal(isSwitch("effort", { name: "alpha" }), true);
	for (const key of ["new", "retire", "assign", "into", "check"]) assert.equal(isSwitch("effort", { name: "alpha", [key]: "x" }), false, `--${key}`);
	assert.equal(isSwitch("effort", {}), false);
	assert.equal(isSwitch("push", { name: "alpha" }), false);
});
