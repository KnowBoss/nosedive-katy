import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runCommand } from "./commands.ts";
import { makeHero, startApp } from "./test-hero.ts";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** One katy command in its own process, as an app's separate calls would be; one that printed no answer says why. */
function cli(cwd: string, name: string, params: Record<string, unknown>): Promise<Record<string, any>> {
	return new Promise((resolve) => {
		const child = spawn(process.execPath, [join(repo, "lib", "katy", "cli-main.ts"), name, JSON.stringify(params)], { cwd, env: { ...process.env, NOSEDIVE_HERO: "" } });
		let out = "";
		let err = "";
		child.stdout.on("data", (data) => (out += data));
		child.stderr.on("data", (data) => (err += data));
		child.on("close", (code, signal) => {
			try {
				resolve(JSON.parse(out.trim().split("\n").at(-1) ?? ""));
			} catch {
				resolve({ ok: false, exit: code, signal, stdout: out, stderr: err });
			}
		});
	});
}

test("with no katy session, a resent item (same key) is stored once and answered with the first", async () => {
	const hero = makeHero();
	const cwd = { cwd: hero };
	const first = await runCommand("tell", { text: "start my day", pilot: "test-pilot", key: "brij-1" }, cwd);
	const again = await runCommand("tell", { text: "start my day", pilot: "test-pilot", key: "brij-1" }, cwd);
	assert.deepEqual([again.id, again.thread, again.duplicate], [first.id, first.thread, true]);
	const work = await runCommand("find-work", { agent: "ada-stone", category: "tidy", pilot: "test-pilot", key: "brij-2" }, cwd);
	assert.equal((await runCommand("find-work", { agent: "ada-stone", category: "tidy", pilot: "test-pilot", key: "brij-2" }, cwd)).id, work.id);
	await assert.rejects(runCommand("tell", { text: "x", pilot: "test-pilot", key: "has spaces" }, cwd), /idempotency key/);
	startApp(hero);
	await runCommand("connect", { session: "s1", mode: "hook" }, cwd);
	const asked = await runCommand("ask", { session: "s1", question: "Go?", options: ["Go"] }, cwd) as { id: string; options: { id: string }[] };
	const answered = await runCommand("answer", { question: asked.id, option: asked.options[0]!.id, pilot: "test-pilot", key: "brij-3" }, cwd);
	const resent = await runCommand("answer", { question: asked.id, option: asked.options[0]!.id, pilot: "test-pilot", key: "brij-3" }, cwd);
	assert.deepEqual([resent.id, resent.duplicate], [answered.id, true], "a resent answer is no 'answered' error");
	const inbound = (await runCommand("wait", { session: "s1", timeout: 0 }, cwd)).inbound as { id: string }[];
	assert.deepEqual(inbound.map(({ id }) => id), [first.id, work.id, answered.id], "each once, in order");
});

test("nothing is lost when many app processes write at once with no katy connected", async () => {
	const hero = makeHero();
	const sent = await Promise.all(Array.from({ length: 16 }, (_, n) => cli(hero, "tell", { text: `message ${n}`, pilot: "test-pilot", key: `k-${n}` })));
	assert.deepEqual(sent.filter((reply) => !reply.ok), [], "every write answered ok; a refusal shows its cause");
	// Resends race the originals' keys: still one each.
	const resent = await Promise.all(Array.from({ length: 16 }, (_, n) => cli(hero, "tell", { text: `message ${n}`, pilot: "test-pilot", key: `k-${n}` })));
	assert.deepEqual(resent.filter((reply) => !reply.ok), [], "every resend answered ok");
	assert.ok(resent.every((reply) => reply.duplicate === true), "each resend found its first");
	startApp(hero);
	await runCommand("connect", { session: "s1", mode: "hook" }, { cwd: hero });
	const inbound = (await runCommand("wait", { session: "s1", timeout: 0 }, { cwd: hero })).inbound as { text: string }[];
	assert.equal(inbound.length, 16);
	assert.deepEqual(new Set(inbound.map(({ text }) => text)), new Set(Array.from({ length: 16 }, (_, n) => `message ${n}`)));
});
