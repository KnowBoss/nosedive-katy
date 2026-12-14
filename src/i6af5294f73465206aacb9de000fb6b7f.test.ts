import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { createEffort } from "../lib/katy/efforts.ts";
import { runImpl } from "../lib/katy/test-hero.ts";
import { PILOT, sh, team } from "../lib/katy/test-team.ts";
import { i6af5294f73465206aacb9de000fb6b7f as impl } from "./i6af5294f73465206aacb9de000fb6b7f.ts";

type Brain = { key: string; effortId: string | null; effort: string | null; current: boolean; orphaned: boolean; leftover: boolean; legacy: boolean; path: string; changedAt: string; bytes: number };

test("brain <brain>", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const made = await createEffort(o, "alpha", { iterations: false });
		const id = /([0-9a-f-]{36})\.md$/.exec(made.path)![1]!;
		const env = { cwd: o.main };
		const switchTo = async (to: string) => {
			const r = await runCommand("effort-switch", { to, pilot: PILOT }, env);
			assert.equal(r.state, "ready", JSON.stringify(r));
		};
		const brain = join(o.main, ".nosedive", "local", "BRAIN.md");
		const parked = (key: string) => join(o.main, ".nosedive", "local", "katy", "efforts", key, "BRAIN.md");
		const brains = async () => (await runCommand("status", {}, env)).brains as Brain[];

		// alpha's brain, parked by alpha's id when the pilot switches to main.
		await switchTo("alpha");
		writeFileSync(brain, "2026-12-11: katy, on alpha.\n\n## Waiting on the pilot\n\n- Merge #12?\n\n## Machine-local\n\n- brij on port 4966\n");
		await switchTo("main");
		assert.ok(existsSync(parked(id)), "parked under the effort's id");
		assert.equal(existsSync(parked("alpha")), false, "never under its name");
		// Main mode's new brain links alpha's and carries its waiting list.
		const mainText = readFileSync(brain, "utf8");
		assert.ok(mainText.includes(`Replaced effort alpha's brain, parked at \`katy/efforts/${id}/BRAIN.md\``), mainText);
		assert.match(mainText, /## Waiting on the pilot\n\nCarried from effort alpha's brain[^\n]*\n\n- Merge #12\?/);

		// katy:status lists the live brain first, then the parked ones.
		const listed = await brains();
		assert.deepEqual(listed.map(({ key, effortId, effort, current, orphaned, leftover, legacy }) => ({ key, effortId, effort, current, orphaned, leftover, legacy })), [
			{ key: "hero", effortId: null, effort: "hero", current: true, orphaned: false, leftover: false, legacy: false },
			{ key: id, effortId: id, effort: "alpha", current: false, orphaned: false, leftover: false, legacy: false },
		]);
		assert.equal(listed[1]!.path, parked(id));
		assert.equal(listed[1]!.bytes, readFileSync(parked(id)).length);
		assert.ok(!Number.isNaN(Date.parse(listed[1]!.changedAt)));

		// katy:brain reads one, scrubbed as the state keeps it.
		const read = await runImpl(impl, o.main, { brain: id });
		assert.equal(read.failed, false, JSON.stringify(read.json));
		assert.deepEqual([read.json.ok, read.json.key, read.json.effort], [true, id, "alpha"]);
		assert.match(read.json.text, /- Merge #12\?/);
		assert.doesNotMatch(read.json.text, /Machine-local|4966/, "no machine-local section");
		// An unknown, empty, missing or malformed brain is no-brain, never invalid.
		for (const args of [{ brain: "nope" }, { brain: "" }, {}, { brain: "../x" }, { brain: "a b" }]) {
			const none = await runImpl(impl, o.main, args);
			assert.deepEqual([none.failed, none.json.ok, none.json.code, none.json.status], [true, false, "no-brain", 404], JSON.stringify(args));
		}
		// Over rpc params, `brain` names the brain and `key` stays the call's idempotency key.
		const viaRpc = await runCommand("brain", { brain: id, key: "brij-brain-1" }, env);
		assert.deepEqual([viaRpc.ok, viaRpc.key, viaRpc.effort], [true, id, "alpha"]);
		await assert.rejects(runCommand("brain", { key: id }, env), (error: Error & { code?: string }) => error.code === "no-brain");

		// Back to alpha, rename it, and switch away and back: the brain survives the rename.
		await switchTo("alpha");
		assert.match(readFileSync(brain, "utf8"), /katy, on alpha/);
		const doc = join(o.main, made.path);
		writeFileSync(doc, readFileSync(doc, "utf8").replace(/^name: alpha$/m, "name: alpha-renamed"));
		sh(o.main, "commit", "-qam", "rename alpha");
		sh(o.main, "push", "-q", "origin", "HEAD:refs/heads/nosedive/effort/alpha");
		await switchTo("main");
		await switchTo("alpha-renamed");
		assert.match(readFileSync(brain, "utf8"), /katy, on alpha/, "the renamed effort's brain is alpha's");
		const after = await brains();
		assert.deepEqual([after[0]!.key, after[0]!.effort, after[0]!.current], [id, "alpha-renamed", true]);
		assert.deepEqual(after.map((one) => one.key).sort(), [id, "hero"].sort());
		assert.equal((await runImpl(impl, o.main, { brain: "main" })).json.effort, "hero", "main, its old name, reads the hero's brain");
	} finally {
		t.done();
	}
});

test("brain <brain>: status only reads, a switch racing it migrates, and status never fails because of brains", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const made = await createEffort(o, "alpha");
		const id = /([0-9a-f-]{36})\.md$/.exec(made.path)![1]!;
		const env = { cwd: o.main };
		const efforts = join(o.main, ".nosedive", "local", "katy", "efforts");
		const status = () => runCommand("status", {}, env);

		// An older katy parked alpha's brain by its name.
		mkdirSync(join(efforts, "alpha"), { recursive: true });
		writeFileSync(join(efforts, "alpha", "BRAIN.md"), "2026-12-01: alpha, by name.\n");
		for (let i = 0; i < 3; i++) {
			const listed = (await status()).brains as Brain[];
			const alpha = listed.find((one) => one.effort === "alpha")!;
			assert.deepEqual([alpha.key, alpha.effortId, alpha.legacy, alpha.orphaned, alpha.path], [id, id, true, false, join(efforts, "alpha", "BRAIN.md")]);
			assert.ok(existsSync(join(efforts, "alpha", "BRAIN.md")), "status moved nothing");
			assert.equal(existsSync(join(efforts, id)), false);
		}
		// katy:brain reads it by the id it is listed under, still moving nothing.
		assert.match((await runImpl(impl, o.main, { brain: id })).json.text, /alpha, by name/);
		assert.ok(existsSync(join(efforts, "alpha", "BRAIN.md")));

		// Status calls racing a switch (brij polls every 10 s): each answers, brains and all; the switch migrates.
		const switching = runCommand("effort-switch", { to: "alpha", pilot: PILOT }, env);
		const polls = await Promise.all(Array.from({ length: 8 }, () => status()));
		const switched = await switching;
		assert.equal(switched.state, "ready", JSON.stringify(switched));
		for (const one of polls) {
			assert.equal(one.ok, true);
			assert.equal(one.brainsError, undefined, JSON.stringify(one.brainsError));
			assert.ok(Array.isArray(one.brains));
		}
		const after = await status();
		assert.equal(existsSync(join(efforts, "alpha")), false, "the switch moved the name folder");
		assert.match(readFileSync(join(o.main, ".nosedive", "local", "BRAIN.md"), "utf8"), /alpha, by name/, "alpha's brain is live");
		assert.deepEqual((after.brains as Brain[]).map(({ key, current, legacy }) => ({ key, current, legacy })), [{ key: id, current: true, legacy: false }]);

		// A brain folder that can't be read (here: a file where the folder should be) fails only `brains`.
		mkdirSync(efforts, { recursive: true });
		renameSync(efforts, `${efforts}.aside`);
		writeFileSync(efforts, "not a folder\n");
		const broken = await status();
		assert.equal(broken.ok, true);
		assert.deepEqual(broken.brains, []);
		assert.match(String(broken.brainsError), /katy can't read/);
		rmSync(efforts);
		renameSync(`${efforts}.aside`, efforts);
	} finally {
		t.done();
	}
});
