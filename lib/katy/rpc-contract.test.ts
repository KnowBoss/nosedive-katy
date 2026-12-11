import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { RPC_PROTOCOL, RPC_VERSION, serveRpc } from "./rpc.ts";
import { makeHero } from "./test-hero.ts";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Lines an rpc writes, as they come. */
function reader(output: PassThrough) {
	const lines: Record<string, any>[] = [];
	let buffer = "";
	output.on("data", (chunk: Buffer) => {
		buffer += chunk.toString();
		const parts = buffer.split("\n");
		buffer = parts.pop()!;
		for (const part of parts) if (part) lines.push(JSON.parse(part));
	});
	const next = (pick: (line: Record<string, any>) => boolean) => new Promise<Record<string, any>>((resolve) => {
		const check = () => {
			const hit = lines.find(pick);
			if (hit) {
				output.off("data", check);
				resolve(hit);
			}
		};
		output.on("data", check);
		check();
	});
	return { lines, next };
}

test("ready names the protocol and version; hello refuses another major", async () => {
	const hero = makeHero();
	const input = new PassThrough();
	const output = new PassThrough();
	const { next } = reader(output);
	const hold = setInterval(() => undefined, 1_000);
	const done = serveRpc(input, output, { cwd: hero });
	const ready = await next((line) => line.event === "ready");
	assert.deepEqual([ready.protocol, ready.version], [RPC_PROTOCOL, RPC_VERSION]);
	input.write(JSON.stringify({ id: 1, method: "hello", params: { version: "1.4" } }) + "\n");
	assert.deepEqual((await next((line) => line.id === 1)).result, { protocol: RPC_PROTOCOL, version: RPC_VERSION });
	input.write(JSON.stringify({ id: 2, method: "hello", params: { version: 2 } }) + "\n");
	const refused = await next((line) => line.id === 2);
	assert.deepEqual([refused.ok, refused.code], [false, "version"]);
	assert.match(refused.error, /built for major 2/);
	input.end();
	await done;
	clearInterval(hold);
});

test("--protocol for another major is refused before anything is served", async () => {
	const hero = makeHero();
	const input = new PassThrough();
	const output = new PassThrough();
	const { lines } = reader(output);
	const result = await serveRpc(input, output, { cwd: hero }, { protocol: "0.9" });
	assert.equal(result.refused, "version");
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(lines.map((line) => [line.event, line.code]), [["refused", "version"]]);
});

/** An app that starts `katy:rpc --app <name>` and reports its pid; it never closes the rpc's stdin itself. */
function startApp(hero: string, name: string) {
	const script = `
		const { spawn } = require("node:child_process");
		const rpc = spawn(process.execPath, [${JSON.stringify(join(repo, "lib", "katy", "rpc-main.ts"))}, "--app", ${JSON.stringify(name)}, "--protocol", "1"], { cwd: ${JSON.stringify(hero)}, env: { ...process.env, NOSEDIVE_HERO: "" }, stdio: ["pipe", "pipe", "inherit"] });
		rpc.stdout.on("data", (d) => process.stdout.write(d));
		rpc.on("exit", (code) => process.stdout.write(JSON.stringify({ event: "rpc-exit", code }) + "\\n"));
		process.stdout.write(JSON.stringify({ event: "rpc-pid", pid: rpc.pid }) + "\\n");
		setInterval(() => {}, 1000);
	`;
	const app = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "inherit"] });
	const output = new PassThrough();
	app.stdout.pipe(output);
	return { app, ...reader(output) };
}

const gone = (pid: number) => {
	try {
		process.kill(pid, 0);
		return false;
	} catch {
		return true;
	}
};

test("one katy:rpc per app, and it stops when the app exits", async () => {
	const hero = makeHero();
	const first = startApp(hero, "brij");
	const pid = (await first.next((line) => line.event === "rpc-pid")).pid as number;
	await first.next((line) => line.event === "ready");
	const lock = join(hero, ".nosedive", "local", "katy", "rpc", "brij.json");
	assert.equal(JSON.parse(readFileSync(lock, "utf8")).pid, pid);
	// A second rpc for the same app is refused; another app gets its own.
	const second = startApp(hero, "brij");
	const refused = await second.next((line) => line.event === "refused");
	assert.equal(refused.code, "rpc-running");
	assert.equal((await second.next((line) => line.event === "rpc-exit")).code, 1);
	second.app.kill("SIGKILL");
	const helm = startApp(hero, "helm");
	await helm.next((line) => line.event === "ready");
	helm.app.kill("SIGKILL");
	// The app dies without a word: its rpc goes too, and its record with it.
	first.app.kill("SIGKILL");
	const deadline = Date.now() + 10_000;
	while (!gone(pid) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
	assert.ok(gone(pid), "the rpc stopped with its app");
	assert.equal(existsSync(lock), false);
});

test("the pilot's presence: set over a named rpc, a presence event follows, and ready carries it", async () => {
	const { startApp } = await import("./test-hero.ts");
	const { runCommand } = await import("./commands.ts");
	const hero = makeHero();
	startApp(hero, "brij");
	await runCommand("connect", { session: "s1", harness: "codex" }, { cwd: hero });
	const input = new PassThrough();
	const output = new PassThrough();
	const { next } = reader(output);
	const hold = setInterval(() => undefined, 1_000);
	const done = serveRpc(input, output, { cwd: hero }, { app: "brij" });
	const ready = await next((line) => line.event === "ready");
	assert.equal(ready.presence.presence, "here");
	input.write(JSON.stringify({ id: 1, method: "presence", params: { presence: "stop", pilot: "dan", via: "brij" } }) + "\n");
	const set = await next((line) => line.id === 1);
	assert.equal(set.ok, true, JSON.stringify(set));
	assert.equal(set.result.presence.presence, "stop");
	const event = await next((line) => line.event === "presence");
	assert.deepEqual([event.presence, event.from, event.by], ["stop", "here", "dan"]);
	input.write(JSON.stringify({ id: 2, method: "push", params: {} }) + "\n");
	const refused = await next((line) => line.id === 2);
	assert.deepEqual([refused.ok, refused.code, refused.status], [false, "stopped", 423]);
	input.end();
	await done;
	clearInterval(hold);
});

test("an app's rpc runs the idle clock: with no action it warns, then marks the pilot away by timeout, and says so", async () => {
	const { startApp } = await import("./test-hero.ts");
	const { runCommand } = await import("./commands.ts");
	const { mkdirSync, writeFileSync } = await import("node:fs");
	const hero = makeHero();
	startApp(hero, "brij");
	mkdirSync(join(hero, ".nosedive", "local"), { recursive: true });
	writeFileSync(join(hero, ".nosedive", "local", "KATY.md"), "- **Take over after**: 2s\n- **Warn before**: 1s\n");
	await runCommand("connect", { session: "s1", harness: "codex" }, { cwd: hero });
	await runCommand("tell", { text: "hi", pilot: "dan" }, { cwd: hero });
	const input = new PassThrough();
	const output = new PassThrough();
	const { next } = reader(output);
	const hold = setInterval(() => undefined, 1_000);
	const done = serveRpc(input, output, { cwd: hero, env: { ...process.env, KATY_TAKEOVER_TICK_MS: "100" } }, { app: "brij" });
	await next((line) => line.event === "ready");
	const away = await next((line) => line.event === "presence" && line.presence === "away");
	assert.equal(away.by, "timeout");
	const items = (await runCommand("thread", {}, { cwd: hero })).items as { kind: string; from?: string; title?: string; text?: string }[];
	assert.ok(items.some((item) => item.kind === "message" && /^You look away: in \d+ min I'll start shipping$/.test(item.title ?? "")));
	assert.ok(items.some((item) => item.kind === "message" && item.from === "katy" && /^You're away; I'm shipping\./.test(item.text ?? "")));
	input.end();
	await done;
	clearInterval(hold);
});

test("an app's rpc runs a timed away's clock: a wind-down, then stop by away-ended and the digest", async () => {
	const { startApp } = await import("./test-hero.ts");
	const { runCommand } = await import("./commands.ts");
	const { mkdirSync, writeFileSync } = await import("node:fs");
	const hero = makeHero();
	startApp(hero, "brij");
	mkdirSync(join(hero, ".nosedive", "local"), { recursive: true });
	writeFileSync(join(hero, ".nosedive", "local", "KATY.md"), "- **Wind down before**: 1s\n");
	await runCommand("presence", { presence: "away", until: "3s", pilot: "test-pilot" }, { cwd: hero });
	const input = new PassThrough();
	const output = new PassThrough();
	const { next } = reader(output);
	const hold = setInterval(() => undefined, 1_000);
	const done = serveRpc(input, output, { cwd: hero, env: { ...process.env, KATY_TAKEOVER_TICK_MS: "100" } }, { app: "brij" });
	await next((line) => line.event === "ready");
	const stop = await next((line) => line.event === "presence" && line.presence === "stop");
	assert.equal(stop.by, "away-ended");
	const items = (await runCommand("thread", {}, { cwd: hero })).items as { kind: string; title?: string; type?: string }[];
	assert.ok(items.some((item) => item.kind === "wind-down"));
	assert.ok(items.some((item) => item.kind === "message" && /^Back from your 3s: here's what shipped, what's packed, what needs you$/.test(item.title ?? "")));
	input.end();
	await done;
	clearInterval(hold);
});
