import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { createEffort, switchEffort } from "./efforts.ts";
import { newByEffort } from "./team.ts";
import { serveRpc } from "./rpc.ts";
import { startApp } from "./test-hero.ts";
import { commit, sh, team } from "./test-team.ts";

// Threads by effort (chats grouped by effort, or none == main): a thread's effort is set
// once when it starts, from its feat's effort else the one current then; katy may retag it; untagged is main.

type Thread = { id: string; effort: string | null; new: boolean };

test("a thread takes the app's effort when it starts, else the current one; later writes never retag it; retag moves it, idempotently", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		await createEffort(o, "beta");
		startApp(o.main);
		const env = { cwd: o.main };
		await runCommand("connect", { session: "s1", harness: "codex", mode: "hook" }, env);
		const threads = async () => (await runCommand("thread", {}, env)).threads as Thread[];
		const effortOf = async (id: string) => (await threads()).find((x) => x.id === id)!.effort;

		// In main mode, a tell with no effort: main (null).
		const a = (await runCommand("tell", { text: "tidy the kb", pilot: "test-pilot", via: "brij" }, env)).thread as string;
		assert.equal(await effortOf(a), null);
		// The app's selected effort wins.
		const b = (await runCommand("tell", { text: "push alpha", pilot: "test-pilot", via: "brij", effort: "alpha" }, env)).thread as string;
		assert.equal(await effortOf(b), "alpha");
		// On beta now: a new thread takes beta; a later message in b keeps b's.
		await switchEffort(o, "beta");
		const said = await runCommand("say", { session: "s1", text: "a new line of work", title: "Beta work" }, env);
		const cId = String(said.thread ?? said.id);
		assert.equal(await effortOf(cId), "beta");
		await runCommand("tell", { text: "more on alpha", pilot: "test-pilot", via: "brij", thread: b, effort: "beta" }, env);
		assert.equal(await effortOf(b), "alpha", "a thread's effort is set once, when it starts");

		// katy retags: a tag event only when it changes.
		const moved = await runCommand("retag", { session: "s1", thread: a, effort: "alpha" }, env);
		assert.deepEqual([moved.effort, moved.changed], ["alpha", true]);
		assert.equal((await runCommand("retag", { session: "s1", thread: a, effort: "alpha" }, env)).changed, false);
		assert.equal((await runCommand("retag", { session: "s1", thread: a, effort: "main" }, env)).effort, null);
		await assert.rejects(runCommand("retag", { session: "s1", thread: a, effort: "Not An Effort" }, env), /isn't an effort name/);
		await assert.rejects(runCommand("retag", { session: "s2", thread: a, effort: "alpha" }, env), /is katy now, not s2/);

		// What a wait hands over carries its thread's effort.
		const inbound = (await runCommand("wait", { session: "s1", timeout: 0 }, env)).inbound as { thread?: string; id: string; threadEffort?: string | null }[];
		const fromB = inbound.filter((i) => (i.thread ?? i.id) === b);
		assert.ok(fromB.length && fromB.every((i) => i.threadEffort === "alpha"), JSON.stringify(inbound));
	} finally {
		t.done();
	}
});

test("newByEffort counts New open threads only: a closed or deleted thread with unread items isn't counted", () => {
	const at = (state: string, effort: string | null, isNew = true) => ({ new: isNew, state, effort });
	assert.deepEqual(newByEffort([
		at("open", "alpha"), at("open", "alpha"), at("open", null),
		at("resolved", "alpha"), at("resolved", null), at("resolved", "beta"),
		at("deleted", "alpha"), at("open", "alpha", false),
	]), { alpha: 2, hero: 1 });
	assert.deepEqual(newByEffort([at("resolved", "beta"), at("deleted", "beta")]), {}, "an effort with no New open thread has no entry");
});

test("retag --feat moves a thread to the effort whose root links the feat, or an ancestor; newByEffort counts New threads per effort", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const c = await createEffort(o, "alpha");
		await switchEffort(o, "alpha");
		const goal = "01a25000-0000-7000-8000-00000000a0a1";
		const child = "01a25000-0000-7000-8000-00000000a0a2";
		const root = sh(o.main, "show", "--name-only", "--format=", c.commit).split("\n").find((p) => p.startsWith("efforts/"))!;
		const text = sh(o.main, "show", `HEAD:${root}`);
		commit(o.main, "goals", {
			[root]: `${text.replace("\n---", `\nlinks:\n  - kb/${goal}.md:\n      rel: goals.feat\n---`)}\n`,
			[`kb/${goal}.md`]: `---\nkind: goal\nid: ${goal}\nname: g\n---\n`,
			[`kb/${child}.md`]: `---\nkind: goal\nid: ${child}\nname: h\nlinks:\n  - kb/${goal}.md:\n      rel: parent.feat\n---\n`,
		});
		await switchEffort(o, "main");
		const env = { cwd: o.main };
		await runCommand("connect", { session: "s1", harness: "codex" }, env);
		const asked = await runCommand("ask", { session: "s1", question: "which?", options: ["a", "b"] }, env);
		const thread = String(asked.thread ?? asked.id);
		const listed = await runCommand("thread", {}, env);
		assert.deepEqual(listed.newByEffort, { hero: 1 }, "an ask marks its thread New, untagged is the hero's");
		// HEAD is main now, but the effort root is still on alpha's branch: found there.
		const r = await runCommand("retag", { session: "s1", thread, feat: child }, env);
		assert.deepEqual([r.effort, r.changed], ["alpha", true]);
		assert.deepEqual((await runCommand("thread", {}, env)).newByEffort, { alpha: 1 });
		assert.deepEqual((await runCommand("status", {}, env)).newByEffort, { alpha: 1 });
		assert.equal((await runCommand("retag", { session: "s1", thread, feat: "01a25000-0000-7000-8000-00000000dead" }, env)).effort, null, "a feat no effort reaches: main");
	} finally {
		t.done();
	}
});

test("say --feat starts a thread in its feat's effort, and a trunk feat's in main though an effort is current; --effort wins; a tagged thread keeps its effort", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const c = await createEffort(o, "alpha");
		await createEffort(o, "beta");
		await switchEffort(o, "alpha");
		const goal = "01a25000-0000-7000-8000-00000000a0b1";
		const trunk = "01a25000-0000-7000-8000-00000000a0b2";
		const root = sh(o.main, "show", "--name-only", "--format=", c.commit).split("\n").find((p) => p.startsWith("efforts/"))!;
		const text = sh(o.main, "show", `HEAD:${root}`);
		commit(o.main, "feats", {
			[root]: `${text.replace("\n---", `\nlinks:\n  - kb/${goal}.md:\n      rel: goals.feat\n---`)}\n`,
			[`kb/${goal}.md`]: `---\nkind: feat\nid: ${goal}\nname: g\n---\n`,
			[`kb/${trunk}.md`]: `---\nkind: feat\nid: ${trunk}\nname: t\n---\n`,
		});
		const env = { cwd: o.main };
		await runCommand("connect", { session: "s1", harness: "codex" }, env);
		const effortOf = async (id: string) => ((await runCommand("thread", {}, env)).threads as Thread[]).find((x) => x.id === id)!.effort;
		const start = async (title: string, extra: Record<string, unknown>) => String((await runCommand("say", { session: "s1", text: title, title, ...extra }, env)).thread);

		const ofGoal = await start("Goal work", { feat: goal });
		const ofTrunk = await start("Trunk work", { feat: trunk });
		const given = await start("Beta work", { feat: goal, effort: "beta" });
		assert.deepEqual([await effortOf(ofGoal), await effortOf(ofTrunk), await effortOf(given)], ["alpha", null, "beta"], "alpha is current: only a feat-less thread takes it");
		assert.equal(await effortOf(await start("Plain work", {})), "alpha");

		// A tagged thread keeps its effort when a later say changes its feat.
		const later = await runCommand("say", { session: "s1", text: "now under the goal", thread: ofTrunk, feat: goal }, env);
		assert.deepEqual([later.effort, (later.feat as { id: string }).id], [null, goal]);
		assert.equal(await effortOf(ofTrunk), null);
	} finally {
		t.done();
	}
});

test("--feat finds a feat doc in an effort root's own folder (where --at mints), in the checkout and on the effort's branch; any other id is still no-feat (#208)", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const c = await createEffort(o, "alpha");
		await switchEffort(o, "alpha");
		const feat = "01a25000-0000-7000-8000-00000000a0c1";
		const root = sh(o.main, "show", "--name-only", "--format=", c.commit).split("\n").find((p) => p.startsWith("efforts/"))!;
		const folder = root.slice(0, root.lastIndexOf("/"));
		const text = sh(o.main, "show", `HEAD:${root}`);
		// Only in the root's folder: no kb/ copy anywhere.
		commit(o.main, "a feat minted with --at", {
			[root]: `${text.replace("\n---", `\nlinks:\n  - ${feat}.md:\n      rel: goals.feat\n---`)}\n`,
			[`${folder}/${feat}.md`]: `---\nkind: feat\nid: ${feat}\nname: at-minted\n---\n`,
		});
		const env = { cwd: o.main };
		await runCommand("connect", { session: "s1", harness: "codex" }, env);

		// In the checkout, on alpha.
		const said = await runCommand("say", { session: "s1", text: "Folder feat", title: "Folder feat", feat }, env);
		assert.deepEqual(said.feat, { id: feat, name: "at-minted" });
		const thread = String(said.thread);

		// HEAD on main: the folder isn't in the checkout, but it is on alpha's branch.
		await switchEffort(o, "main");
		assert.equal(sh(o.main, "ls-files", folder), "", "the checkout holds no copy now");
		await runCommand("thread-feat", { session: "s1", thread, feat: "none" }, env);
		const set = await runCommand("thread-feat", { session: "s1", thread, feat: feat.toUpperCase() }, env);
		assert.equal((set.feat as { id: string; name: string }).name, "at-minted");

		const dead = "01a25000-0000-7000-8000-00000000dead";
		await assert.rejects(runCommand("say", { session: "s1", text: "x", title: "x", feat: dead }, env), (e: Error & { code?: string }) => e.code === "no-feat");
	} finally {
		t.done();
	}
});

test("katy:rpc writes an effort event when the main checkout's effort changes", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		const input = new PassThrough();
		const output = new PassThrough();
		const lines: Record<string, unknown>[] = [];
		let buffer = "";
		output.on("data", (chunk: Buffer) => {
			buffer += chunk.toString();
			const parts = buffer.split("\n");
			buffer = parts.pop()!;
			for (const part of parts) if (part) lines.push(JSON.parse(part));
		});
		const hold = setInterval(() => undefined, 1_000);
		const done = serveRpc(input, output, { cwd: o.main });
		while (!lines.some((l) => l.event === "ready")) await new Promise((r) => setTimeout(r, 20));
		await new Promise((r) => setTimeout(r, 1_200));
		input.write(`${JSON.stringify({ id: 1, method: "effort", params: { name: "alpha" } })}\n`);
		// The reply comes at once (the switch is preparing); the switch itself runs a dozen git commands. Wait for it to end
		// (its effort-switch event, ready or failed), then for the watcher's next look (it polls each second), with room
		// for a loaded machine.
		const switched = Date.now() + 60_000;
		const ended = (l: Record<string, unknown>) => l.event === "effort-switch" && (l.state === "ready" || l.state === "failed");
		while (!lines.some(ended) && Date.now() < switched) await new Promise((r) => setTimeout(r, 50));
		const deadline = Date.now() + 15_000;
		while (!lines.some((l) => l.event === "effort") && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
		input.end();
		await done;
		clearInterval(hold);
		// The long wait can't hide a hung or failed switch.
		const end = lines.find(ended);
		assert.ok(end, `the switch never ended: ${JSON.stringify(lines.filter((l) => l.event === "effort-switch"))}`);
		assert.equal(end.state, "ready", `the switch failed: ${JSON.stringify(end)}`);
		const effort = lines.find((l) => l.event === "effort");
		assert.ok(effort, JSON.stringify(lines));
		assert.deepEqual([effort.effort, effort.branch, effort.via], ["alpha", "alpha", "katy"]);
		assert.equal((lines.find((l) => l.id === 1) as { ok: boolean }).ok, true);
	} finally {
		t.done();
	}
});

test("a thread the app starts in main while the checkout is in an effort stays in main: katy's first say or ask there doesn't move it", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		await switchEffort(o, "alpha");
		startApp(o.main);
		const env = { cwd: o.main };
		await runCommand("connect", { session: "s1", harness: "codex", mode: "hook" }, env);
		const effortOf = async (id: string) => ((await runCommand("thread", {}, env)).threads as Thread[]).find((x) => x.id === id)!.effort;
		// brij's picker on main sends effort: main; with no effort, a tell takes the current one (alpha).
		const told = await runCommand("tell", { text: "rotate the VM's key", pilot: "test-pilot", via: "brij", effort: "main" }, env);
		const main = told.thread as string;
		assert.equal(told.effort, null);
		const plain = (await runCommand("tell", { text: "the picker's badge", pilot: "test-pilot", via: "brij" }, env)).thread as string;
		await runCommand("say", { session: "s1", text: "on it", "reply-to": main }, env);
		await runCommand("ask", { session: "s1", question: "now or later?", options: ["now", "later"], thread: main }, env);
		await runCommand("say", { session: "s1", text: "on it", "reply-to": plain }, env);
		assert.deepEqual([await effortOf(main), await effortOf(plain)], [null, "alpha"]);
		const { newByEffort } = await runCommand("thread", {}, env);
		assert.deepEqual(newByEffort, { hero: 1 }, "katy's question marks it New in the hero");
	} finally {
		t.done();
	}
});

// The tag events in katy's log (.nosedive/local/katy/log.jsonl): `thread`'s items never show them.
const tagsOf = (main: string, thread: string) =>
	readFileSync(join(main, ".nosedive", "local", "katy", "log.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { kind: string; thread?: string; effort?: string | null }).filter((e) => e.kind === "tag" && e.thread === thread);

test("a thread started in main mode records a main tag, with main named or not", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const env = { cwd: o.main };
		for (const effort of [{ effort: "main" }, {}]) {
			const told = await runCommand("tell", { text: "tidy the kb", pilot: "test-pilot", via: "brij", ...effort }, env);
			assert.equal(told.effort, null);
			assert.deepEqual(tagsOf(o.main, told.thread as string).map((e) => e.effort), [null], "one tag event, main");
		}
	} finally {
		t.done();
	}
});

for (const named of [true, false]) {
	test(`a thread started in main mode (main ${named ? "named" : "not named"}) stays in main when the checkout switches to an effort before katy's first reply`, async () => {
		const t = team(1);
		try {
			const o = t.machines[0]!;
			await createEffort(o, "alpha");
			startApp(o.main);
			const env = { cwd: o.main };
			await runCommand("connect", { session: "s1", harness: "codex", mode: "hook" }, env);
			const told = await runCommand("tell", { text: "tidy the kb", pilot: "test-pilot", via: "brij", ...(named ? { effort: "main" } : {}) }, env);
			const id = told.thread as string;
			await switchEffort(o, "alpha");
			await runCommand("say", { session: "s1", text: "on it", "reply-to": id }, env);
			await runCommand("ask", { session: "s1", question: "now or later?", options: ["now", "later"], thread: id }, env);
			const listed = await runCommand("thread", {}, env);
			assert.equal((listed.threads as Thread[]).find((x) => x.id === id)!.effort, null);
			assert.deepEqual(listed.newByEffort, { hero: 1 }, "katy's question marks it New in the hero");
			assert.deepEqual(tagsOf(o.main, id).map((e) => e.effort), [null], "only its first tag, main");
		} finally {
			t.done();
		}
	});
}

test("a follow-up a Wrap up opens in main mode stays in main when katy's first reply there comes in an effort", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		startApp(o.main);
		const env = { cwd: o.main };
		await runCommand("connect", { session: "s1", harness: "codex", mode: "hook" }, env);
		const closing = (await runCommand("tell", { text: "tidy the kb", pilot: "test-pilot", via: "brij" }, env)).thread as string;
		await runCommand("close-request", { thread: closing, pilot: "test-pilot", via: "brij" }, env);
		const closed = await runCommand("close", { session: "s1", thread: closing, finding: "Tidied.", followUps: [{ text: "Which old docs should go?", title: "Old docs to drop" }] }, env);
		const id = (closed.opened as { thread: string }[])[0]!.thread;
		assert.deepEqual(tagsOf(o.main, id).map((e) => e.effort), [null], "its first tag, main");
		await switchEffort(o, "alpha");
		await runCommand("say", { session: "s1", text: "on it", thread: id }, env);
		assert.equal(((await runCommand("thread", {}, env)).threads as Thread[]).find((x) => x.id === id)!.effort, null);
		assert.deepEqual(tagsOf(o.main, id).map((e) => e.effort), [null], "only its first tag, main");
	} finally {
		t.done();
	}
});

test("effort --retire --into moves the retired effort's threads to the target, as katy; a dry run only lists them", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "bravo");
		await createEffort(o, "alpha", { from: "bravo" });
		sh(o.main, "push", "-q", t.remote, "refs/remotes/origin/nosedive/katy/effort/alpha:refs/heads/nosedive/katy/effort/bravo");
		startApp(o.main);
		const env = { cwd: o.main };
		await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5", mode: "hook" }, env);
		const threads = async () => (await runCommand("thread", {}, env)).threads as Thread[];
		const effortOf = async (id: string) => (await threads()).find((x) => x.id === id)!.effort;
		const a1 = (await runCommand("tell", { text: "alpha one", pilot: "test-pilot", via: "brij", effort: "alpha" }, env)).thread as string;
		const a2 = (await runCommand("tell", { text: "alpha two", pilot: "test-pilot", via: "brij", effort: "alpha" }, env)).thread as string;
		const m = (await runCommand("tell", { text: "tidy the kb", pilot: "test-pilot", via: "brij" }, env)).thread as string;
		await runCommand("close", { session: "s1", thread: a2 }, env);

		const dry = (await runCommand("effort", { retire: "alpha", into: "bravo", "dry-run": true }, env)).retired as { threads: string[]; commit: string | null };
		assert.deepEqual([dry.commit, [...dry.threads].sort()], [null, [a1, a2].sort()], "open and resolved ones");
		assert.equal(await effortOf(a1), "alpha", "a dry run retags nothing");
		assert.match(((await runCommand("effort", { retire: "alpha", into: "bravo", "dry-run": true }, env)).retired as { threadsNote: string }).threadsNote, /A real run retags these 2 thread\(s\) to bravo/);

		const r = (await runCommand("effort", { retire: "alpha", into: "bravo" }, env)).retired as { threads: string[]; commit: string; into: { effort: string }; threadsNote: string };
		assert.deepEqual([r.into.effort, [...r.threads].sort()], ["bravo", [a1, a2].sort()]);
		assert.match(r.threadsNote, /retagged to bravo already, before the pushes: if the push to nosedive\/katy\/effort\/bravo fails, retag them back/);
		assert.deepEqual([await effortOf(a1), await effortOf(a2), await effortOf(m)], ["bravo", "bravo", null]);
		await assert.rejects(runCommand("effort", { into: "bravo" }, env), /--into goes with --retire/);
	} finally {
		t.done();
	}
});
