import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { createEffort } from "../lib/katy/efforts.ts";
import { runImpl } from "../lib/katy/test-hero.ts";
import { PILOT, sh, team } from "../lib/katy/test-team.ts";
import { i3d6244240de85385824a79646aaedf15 as impl } from "./i3d6244240de85385824a79646aaedf15.ts";

type Brain = { key: string; effortId: string | null; effort: string | null; current: boolean; orphaned: boolean; path: string; changedAt: string; bytes: number };

test("brain <key>", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const made = await createEffort(o, "alpha");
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
		assert.deepEqual(listed.map(({ key, effortId, effort, current, orphaned }) => ({ key, effortId, effort, current, orphaned })), [
			{ key: "main", effortId: null, effort: "main", current: true, orphaned: false },
			{ key: id, effortId: id, effort: "alpha", current: false, orphaned: false },
		]);
		assert.equal(listed[1]!.path, parked(id));
		assert.equal(listed[1]!.bytes, readFileSync(parked(id)).length);
		assert.ok(!Number.isNaN(Date.parse(listed[1]!.changedAt)));

		// katy:brain reads one, scrubbed as the state keeps it.
		const read = await runImpl(impl, o.main, { key: id });
		assert.equal(read.failed, false, JSON.stringify(read.json));
		assert.deepEqual([read.json.ok, read.json.key, read.json.effort], [true, id, "alpha"]);
		assert.match(read.json.text, /- Merge #12\?/);
		assert.doesNotMatch(read.json.text, /Machine-local|4966/, "no machine-local section");
		const none = await runImpl(impl, o.main, { key: "nope" });
		assert.deepEqual([none.failed, none.json.ok, none.json.code], [true, false, "no-brain"]);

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
		assert.deepEqual(after.map((one) => one.key).sort(), [id, "main"].sort());
		assert.equal((await runImpl(impl, o.main, { key: "main" })).json.effort, "main");
	} finally {
		t.done();
	}
});
