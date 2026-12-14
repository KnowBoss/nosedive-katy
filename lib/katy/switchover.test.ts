import assert from "node:assert/strict";
import fs, { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { createEffort, readMarker, setMeta, switchEffort, switchingFile, takeSwitching } from "./efforts.ts";
import { findHero } from "./hero.ts";
import { serveRpc } from "./rpc.ts";
import { HERO_KEY, planSwitch, prepareSwitch } from "./switchover.ts";
import { commit, HERO_ID, sh, team } from "./test-team.ts";

// The effort switchover (goal katy-effort-switchover). Every remote is a temp bare repo; nothing reaches a real one.

type Item = { kind: string; from?: string; text?: string; thread?: string; title?: string; data?: Record<string, string> };
const items = async (cwd: string) => (await runCommand("thread", {}, { cwd })) as { items: Item[]; threads: { id: string; title?: string; effort: string | null }[] };
/** effort-switch from a shell: a failed switch is ok:false (exit 1), its outcome in `details`; this gives the outcome. */
const failedSwitch = (params: Record<string, unknown>, env: { cwd: string }) =>
	runCommand("effort-switch", params, env).then(
		(r) => assert.fail(`expected a failed switch, got ${JSON.stringify(r).slice(0, 300)}`),
		(e: { code?: string; details?: Record<string, any> }) => {
			assert.ok(e.details, `a refusal before the switch: ${e.code}`);
			assert.equal(e.details.code, e.code);
			return e.details as Record<string, any>;
		},
	);
const config = (dir: string, key: string) => {
	try {
		return sh(dir, "config", "--get", key);
	} catch {
		return null;
	}
};

test("effort-switch opens a Switching thread tagged with the target, says stand by, prepares the environment, then says ready", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		const env = { cwd: o.main };
		const done = await runCommand("effort-switch", { to: "alpha", pilot: "test-pilot", via: "brij" }, env);
		assert.deepEqual([done.state, done.to, done.from, done.branch], ["ready", "alpha", "hero", "alpha"]);
		// The checkout, the config and the marker.
		assert.equal(sh(o.main, "branch", "--show-current"), "alpha");
		assert.equal(config(o.main, HERO_KEY), HERO_ID);
		assert.equal(config(o.main, "branch.alpha.merge"), "refs/heads/nosedive/effort/alpha");
		assert.deepEqual(readMarker(o.main) && [readMarker(o.main)!.effort, readMarker(o.main)!.branch], ["alpha", "alpha"]);
		assert.equal(existsSync(switchingFile(o.main)), false, "the switch in flight is released");
		// The thread: the pilot's request, katy's stand-by, then ready with the git config.
		const { items: all, threads } = await items(o.main);
		const thread = threads.find((x) => x.id === done.thread)!;
		assert.deepEqual([thread.title, thread.effort], ["Switching to alpha", "alpha"]);
		const said = all.filter((i) => i.thread === done.thread && i.kind === "message").map((i) => i.text!);
		assert.equal(said.length, 2);
		assert.match(said[0]!, /^Please stand by while your environment is prepared for the alpha effort/);
		assert.match(said[1]!, /^Ready: you're on \*\*alpha\*\*, on `alpha` \(recording to `nosedive\/effort\/alpha`, no PR yet\)/);
		assert.match(said[1]!, new RegExp(`\`\`\`\\n${HERO_KEY.replace(".", "\\.")} ${HERO_ID}\\n`));
		assert.match(said[1]!, /Set `nosedive\.hero` to this hero's id/);
		assert.match(said[1]!, /run `nosedive seed`/, "the pre-push gate is checked, not installed");
		// Katy's session hears the request, then the outcome, in that thread.
		const signals = all.filter((i) => i.kind === "effort" && i.thread === done.thread).map((i) => i.data!.state);
		assert.deepEqual(signals, ["preparing", "ready"]);
		// BRAIN.md is alpha's; main mode's is kept.
		assert.match(readFileSync(join(o.main, ".nosedive", "local", "BRAIN.md"), "utf8"), /effort alpha/);
		// And back to main: no effort, no PR.
		const back = await runCommand("effort-switch", { to: "main", pilot: "test-pilot" }, env);
		assert.deepEqual([back.state, back.branch, sh(o.main, "branch", "--show-current"), readMarker(o.main)!.effort], ["ready", "main", "main", null]);
		assert.equal((await items(o.main)).threads.find((x) => x.id === back.thread)!.effort, null);
	} finally {
		t.done();
	}
});

test("a dirty tree fails the switch, listing the files; nothing moves, nothing is stashed, and the marker stays", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		writeFileSync(join(o.main, "kb", `${HERO_ID}.md`), "changed\n");
		const r = await failedSwitch({ to: "alpha", pilot: "test-pilot" }, { cwd: o.main });
		assert.deepEqual([r.state, r.code], ["failed", "dirty"]);
		assert.equal(sh(o.main, "branch", "--show-current"), "main");
		assert.equal(readMarker(o.main), null);
		assert.equal(sh(o.main, "stash", "list"), "");
		assert.equal(readFileSync(join(o.main, "kb", `${HERO_ID}.md`), "utf8"), "changed\n");
		const said = (await items(o.main)).items.filter((i) => i.thread === r.thread && i.kind === "message").map((i) => i.text!);
		assert.match(said[1]!, /^I couldn't prepare your environment for the alpha effort: .*uncommitted changes/);
		assert.match(said[1]!, /Nothing moved: you're still on the hero/);
		assert.match(said[1]!, new RegExp(`\`kb/${HERO_ID}\\.md\``));
		assert.match(said[1]!, /I never stash on my own/);
	} finally {
		t.done();
	}
});

test("a checkout whose nosedive.hero names another hero is refused, unchanged", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		sh(o.main, "config", HERO_KEY, "01a25000-0000-7000-8000-00000000beef");
		const r = await failedSwitch({ to: "alpha", pilot: "test-pilot" }, { cwd: o.main });
		assert.deepEqual([r.state, r.code, sh(o.main, "branch", "--show-current"), config(o.main, HERO_KEY)], ["failed", "hero-mismatch", "main", "01a25000-0000-7000-8000-00000000beef"]);
	} finally {
		t.done();
	}
});

test("the target is checked before any thread opens: unknown, a bad name, or a switch already under way", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		const env = { cwd: o.main };
		const code = async (params: Record<string, unknown>) => runCommand("effort-switch", { pilot: "test-pilot", ...params }, env).then(() => "ok", (e: { code?: string }) => e.code);
		assert.equal(await code({ to: "nope" }), "missing");
		assert.equal(await code({ to: "Bad Name" }), "invalid");
		mkdirSync(dirname(switchingFile(o.main)), { recursive: true });
		writeFileSync(switchingFile(o.main), JSON.stringify({ pid: process.pid, to: "alpha", since: new Date().toISOString() }));
		assert.equal(await code({ to: "alpha" }), "switching");
		assert.equal((await items(o.main)).threads.length, 0, "no thread opened");
	} finally {
		t.done();
	}
});

test("any pilot may switch to another pilot's effort: a contributor, its lead (meta.pilot) unchanged", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		await createEffort(o, "theirs", { pilot: "someone-else" });
		const env = { cwd: o.main };
		const root = sh(o.main, "ls-tree", "-r", "--name-only", "origin/nosedive/effort/theirs", "efforts/theirs");
		const before = sh(o.main, "rev-parse", "origin/nosedive/effort/theirs");
		const plan = await planSwitch(o, "theirs");
		assert.equal(plan.effort?.pilot, "someone-else");
		const done = await runCommand("effort-switch", { to: "theirs", pilot: "test-pilot", via: "brij" }, env);
		assert.deepEqual([done.state, done.to, done.lead, done.contributor, sh(o.main, "branch", "--show-current")], ["ready", "theirs", "someone-else", true, "theirs"]);
		// Nothing about the effort changed: its root on the branch and on origin still name its lead.
		assert.match(readFileSync(join(o.main, root), "utf8"), /^  pilot: someone-else$/m);
		assert.equal(sh(o.main, "status", "--porcelain"), "");
		assert.equal(sh(o.main, "rev-parse", "HEAD"), before);
		const said = (await items(o.main)).items.filter((i) => i.thread === done.thread && i.kind === "message").map((i) => i.text!);
		assert.match(said[1]!, /^Ready: you're contributing to \*\*theirs\*\*, led by someone-else, on `theirs` \(recording to `nosedive\/effort\/theirs`, no PR yet\)/);
		// efforts and status say who leads and that this pilot contributes.
		const efforts = await runCommand("efforts", {}, env);
		assert.deepEqual([efforts.effort, efforts.lead, efforts.contributor], ["theirs", "someone-else", true]);
		assert.match(String(efforts.markdown), /^- \*\*theirs\*\* \(current, you're contributing\): stage design, lead someone-else, /m);
		assert.match(String(efforts.markdown), /^- alpha: stage design, lead test-pilot \(you\), /m);
		const status = await runCommand("status", {}, env);
		assert.deepEqual([status.effort, status.lead, status.contributor], ["theirs", "someone-else", true]);
		// The pilot's own effort: its lead, no contributor.
		const own = await runCommand("effort-switch", { to: "alpha", pilot: "test-pilot", via: "brij" }, env);
		assert.deepEqual([own.state, own.lead, own.contributor], ["ready", "test-pilot", false]);
		const mine = await runCommand("status", {}, env);
		assert.deepEqual([mine.lead, mine.contributor], ["test-pilot", false]);
		const hero = await runCommand("effort-switch", { to: "hero", pilot: "test-pilot", via: "brij" }, env);
		assert.deepEqual([hero.state, hero.lead, hero.contributor], ["ready", null, false]);
	} finally {
		t.done();
	}
});

test("a branch strictly behind is fast-forwarded; a diverged one is left as it is, said so", async () => {
	const t = team(2);
	try {
		const [a, b] = t.machines as [typeof t.machines[0], typeof t.machines[0]];
		await createEffort(a, "alpha");
		sh(b.main, "fetch", "-q", "origin");
		sh(b.main, "switch", "-q", "-c", "alpha", "--track", "origin/nosedive/effort/alpha");
		// Another machine records the effort's PR: the switch fetches it, and the ready message names it.
		const doc = sh(b.main, "ls-files", "efforts/alpha");
		commit(b.main, "its PR", { [doc]: setMeta(readFileSync(join(b.main, doc), "utf8"), "hero-pr", "9") });
		sh(b.main, "push", "-q", "origin", "alpha:nosedive/effort/alpha");
		const r = await runCommand("effort-switch", { to: "alpha", pilot: "test-pilot" }, { cwd: a.main });
		assert.deepEqual([r.state, r.heroPr], ["ready", 9]);
		const said = (await items(a.main)).items.filter((i) => i.thread === r.thread && i.kind === "message").map((i) => i.text!);
		assert.match(said[1]!, /\(recording to `nosedive\/effort\/alpha`, PR #9\)/);
		assert.ok((r.did as string[]).some((d) => /Fast-forwarded `alpha` by 1 commit\./.test(d)), JSON.stringify(r.did));
		assert.equal(sh(a.main, "rev-parse", "alpha"), sh(b.main, "rev-parse", "alpha"));
		// Diverged: a's own commit, and b's new one.
		commit(a.main, "mine");
		commit(b.main, "theirs");
		sh(b.main, "push", "-q", "origin", "alpha:nosedive/effort/alpha");
		const again = await runCommand("effort-switch", { to: "alpha", pilot: "test-pilot" }, { cwd: a.main });
		assert.equal(again.state, "ready");
		assert.ok((again.fix as string[]).some((f) => /1 commit its upstream lacks and is 1 behind/.test(f)), JSON.stringify(again.fix));
	} finally {
		t.done();
	}
});

test("katy:rpc answers at once, then writes effort-switch preparing and ready, and only then the effort event", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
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
		const done = serveRpc(input, output, { cwd: o.main });
		while (!lines.some((l) => l.event === "ready")) await new Promise((r) => setTimeout(r, 20));
		await new Promise((r) => setTimeout(r, 1_200));
		input.write(`${JSON.stringify({ id: 1, method: "effort-switch", params: { to: "alpha", pilot: "test-pilot", via: "brij" } })}\n`);
		const deadline = Date.now() + 15_000;
		while (!lines.some((l) => l.event === "effort") && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
		input.end();
		await done;
		clearInterval(hold);
		const order = lines.filter((l) => l.id === 1 || l.event === "effort-switch" || l.event === "effort").map((l) => (l.id === 1 ? `answer:${l.result.state}` : l.event === "effort" ? `effort:${l.effort}:${l.via}` : `switch:${l.state}`));
		assert.ok(order.includes("switch:preparing"), `the preparing event: ${JSON.stringify(order)}`);
		assert.ok(order.indexOf("switch:preparing") < order.indexOf("switch:ready"), JSON.stringify(order));
		assert.deepEqual(order.filter((x) => x !== "switch:preparing").slice(-2), ["switch:ready", "effort:alpha:katy"], JSON.stringify(order));
		assert.ok(order.indexOf("answer:preparing") >= 0 && order.indexOf("answer:preparing") < order.indexOf("switch:ready"), JSON.stringify(order));
		assert.equal(order.filter((x) => x.startsWith("effort:")).length, 1, "HEAD moving mid-switch doesn't make an early effort event");
		const ready = lines.find((l) => l.event === "effort-switch" && l.state === "ready")!;
		assert.deepEqual([ready.to, ready.from, ready.branch, ready.thread], ["alpha", "hero", "alpha", lines.find((l) => l.id === 1)!.result.thread]);
	} finally {
		t.done();
	}
});

// ---- one path moves the checkout (the moot of katy#39: katy:effort bypassed the lock, and the config was set too late)

test("katy:effort <name> is refused while a switch is in flight; HEAD and the marker don't move", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		await createEffort(o, "beta");
		const held = takeSwitching(o.main, "alpha");
		try {
			const r = await runCommand("effort", { name: "beta" }, { cwd: o.main }).then(() => "ok", (e: { code?: string }) => e.code);
			assert.equal(r, "switching");
			await assert.rejects(switchEffort(o, "beta"), /a switch to alpha is under way/, "switchEffort itself refuses outside the switchover");
		} finally {
			held.release();
		}
		assert.equal(sh(o.main, "branch", "--show-current"), "main");
		assert.equal(readMarker(o.main), null);
	} finally {
		t.done();
	}
});

test("katy:effort <name> during a switchover's state save is refused, so ready names the branch HEAD is on", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		await createEffort(o, "beta");
		const hero = findHero(o.main);
		const plan = await planSwitch(o, "alpha");
		const held = takeSwitching(o.main, "alpha");
		let during: string | undefined;
		const outcome = await prepareSwitch(hero, plan, {
			save: async () => {
				during = await runCommand("effort", { name: "beta" }, { cwd: o.main }).then(() => "ok", (e: { code?: string }) => e.code);
				return {};
			},
		}).finally(() => held.release());
		assert.equal(during, "switching");
		assert.deepEqual([outcome.state, outcome.branch], ["ready", "alpha"]);
		assert.equal(sh(o.main, "branch", "--show-current"), "alpha");
		assert.equal(readMarker(o.main)!.branch, "alpha");
	} finally {
		t.done();
	}
});

test("katy:effort <name> runs the switchover: its Switching thread, nosedive.hero, the marker, via katy", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		const r = await runCommand("effort", { name: "alpha" }, { cwd: o.main });
		assert.deepEqual([r.state, r.branch, sh(o.main, "branch", "--show-current")], ["ready", "alpha", "alpha"]);
		assert.ok(r.findWork, "it still says how to find work");
		assert.equal(config(o.main, HERO_KEY), HERO_ID);
		assert.equal(readMarker(o.main)!.effort, "alpha");
		assert.equal(existsSync(switchingFile(o.main)), false);
		const { items: all, threads } = await items(o.main);
		assert.equal(threads.find((x) => x.id === r.thread)!.title, "Switching to alpha");
		assert.match(all.find((i) => i.thread === r.thread && i.kind === "message" && /^Ready:/.test(i.text ?? ""))!.text!, /Set `nosedive\.hero`/);
		// A failed switch answers ok:false with its code, and its thread says what to do.
		writeFileSync(join(o.main, "kb", `${HERO_ID}.md`), "changed\n");
		const failed = await runCommand("effort", { name: "main" }, { cwd: o.main }).then(() => null, (e: { code?: string; details?: Record<string, unknown> }) => e);
		assert.equal(failed?.code, "dirty");
		assert.ok(failed?.details?.thread, "it names the switchover's thread");
		assert.equal(sh(o.main, "branch", "--show-current"), "alpha");
	} finally {
		t.done();
	}
});

test("nosedive.hero that can't be set stops the switch before the checkout moves", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		// A held config lock: git config fails, as on a locked or read-only .git/config.
		const lock = join(sh(o.main, "rev-parse", "--path-format=absolute", "--git-common-dir"), "config.lock");
		writeFileSync(lock, "");
		const r = await failedSwitch({ to: "alpha", pilot: "test-pilot" }, { cwd: o.main });
		assert.deepEqual([r.state, r.code], ["failed", "config"]);
		assert.equal(sh(o.main, "branch", "--show-current"), "main", "the checkout didn't move");
		assert.equal(readMarker(o.main), null);
		const said = (await items(o.main)).items.filter((i) => i.thread === r.thread && i.kind === "message").map((i) => i.text!);
		assert.match(said[1]!, /couldn't set nosedive\.hero/);
		assert.match(said[1]!, /Nothing moved: you're still on the hero/);
	} finally {
		t.done();
	}
});

test("takeSwitching is atomic: a second request landing mid-take loses, and a stale record is taken over", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const file = switchingFile(o.main);
		mkdirSync(dirname(file), { recursive: true });
		// Another request (katy:rpc's) runs between this one's look and its write: exactly one may win.
		const real = fs.writeFileSync;
		let nested: string | undefined;
		let fired = false;
		fs.writeFileSync = ((path: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
			if (!fired && typeof path === "string" && path.startsWith(file)) {
				fired = true;
				try {
					takeSwitching(o.main, "beta");
					nested = "won";
				} catch (error) {
					nested = (error as { code?: string }).code;
				}
			}
			return (real as (...a: unknown[]) => void)(path, ...rest);
		}) as typeof fs.writeFileSync;
		syncBuiltinESMExports();
		let outer: string;
		try {
			takeSwitching(o.main, "alpha");
			outer = "won";
		} catch (error) {
			outer = (error as { code?: string }).code ?? "error";
		} finally {
			fs.writeFileSync = real;
			syncBuiltinESMExports();
		}
		assert.ok(fired, "the second request ran mid-take");
		assert.deepEqual([outer, nested].sort(), ["switching", "won"], `outer ${outer}, nested ${nested}`);
		rmSync(file, { force: true });
		// A stale record (its process gone, or half-written) is taken over.
		const dead = spawn(process.execPath, ["-e", ""]);
		await new Promise((r) => dead.on("exit", r));
		writeFileSync(file, JSON.stringify({ pid: dead.pid, to: "gone", since: new Date().toISOString() }));
		const taken = takeSwitching(o.main, "alpha");
		assert.equal(JSON.parse(readFileSync(file, "utf8")).to, "alpha");
		taken.release();
		writeFileSync(file, "{");
		takeSwitching(o.main, "alpha").release();
		assert.equal(existsSync(file), false);
	} finally {
		t.done();
	}
});
