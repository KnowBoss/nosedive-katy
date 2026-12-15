import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { BLOCKED_AFTER_MS, expireApproval, requestApproval } from "./approvals.ts";
import { PRESENCE_LABELS, cleanPresence } from "./channel.ts";
import { PRESENCE_RULES, runCommand } from "./commands.ts";
import { FIND_WORK, TIDY_KEYS, tidyOnly } from "./find-work.ts";
import { findHero } from "./hero.ts";
import { agentBriefText, elsewhereBriefText, TIDY_BRIEF, unnamedBriefText } from "./hooks.ts";
import { brainFile } from "./live-state.ts";
import { COMMAND_RULES, PLAYBOOK } from "./playbook.ts";
import { makeHero, rosterHero } from "./test-hero.ts";
import { WIND_DOWN_END, WIND_DOWN_START, WIND_DOWN_TITLE, writeBraindump } from "./winddown.ts";

// Presence as Ship / Tidy / Rest (katy-rpc 1.26.57): named for what katy's team does, the stored values unchanged.

test("the three presences are named Ship, Tidy and Rest, each with a one-line meaning, over the stored here, away and stop", () => {
	assert.deepEqual(Object.keys(PRESENCE_LABELS), ["here", "away", "stop"], "the stored values, unchanged");
	assert.deepEqual(Object.values(PRESENCE_LABELS).map((l) => l.name), ["Ship", "Tidy", "Rest"]);
	assert.equal(PRESENCE_LABELS.here.meaning, "You're watching: the team builds and lands, and approvals come to you.");
	assert.match(PRESENCE_LABELS.away.meaning, /^You're not watching \(set by hand, by your AFK timer or by Wrap up for me\): the team does only low-risk work \(reviews and checks, rebases, tests, docs, flaky-test fixes and cleanup\), nothing that needs your word and no new risky builds; its asks wait for you\. Anything you do in the app returns you to Ship, except after Wrap up for me, which keeps the working day\.$/);
	// Every app shows the meanings: in the second person, and naming no app.
	for (const label of Object.values(PRESENCE_LABELS)) assert.doesNotMatch(label.meaning, /brij|the pilot/i, label.name);
	for (const label of Object.values(PRESENCE_LABELS)) assert.ok(label.meaning.length > 20 && !label.meaning.includes("\n"), `one line: ${label.name}`);
	// Each name means its stored value; afk is still away, and work and play (the names before Ship and Tidy) still go.
	assert.deepEqual(["ship", "Tidy", " REST ", "afk", "work", "play", "here", "away", "stop"].map(cleanPresence), ["here", "away", "stop", "away", "here", "away", "here", "away", "stop"]);
	assert.throws(() => cleanPresence("sleep"), /ship \(here\), tidy \(away\) or rest \(stop\)/);
});

test("each presence's rules text says what the team does in Ship, Tidy and Rest, with the Tidy rule for find-work", () => {
	const { here, away, stop } = PRESENCE_RULES;
	assert.match(here, /^Ship \(stored as here\): the pilot is watching\. The team builds and lands/);
	assert.match(here, /approvals go to the pilot: ask before merges and every other step that needs their word/);
	assert.match(away, /^Tidy \(stored as away\): the pilot isn't watching \(set by hand, by their AFK timer, or by Wrap up for me\)/);
	assert.match(away, /The team does only low-risk work: reviews and checks, rebases, tests, docs, flaky-test fixes and cleanup\./);
	assert.match(away, /Nothing that needs the pilot's word \(no merges, force pushes, deletes or publishing\) and no new risky builds: start no build that will need their word to land\./);
	assert.match(away, /find-work picks only the low-risk categories .*code tidy-only/);
	assert.match(away, /Asks still go to the app and wait there/);
	assert.match(away, /Fill idle roster slots yourself with that work: no proposal and no approval .*post one FYI note per start in the effort's thread .*"started: <agent> on <work>"/);
	assert.match(away, /At most 2 agents run test suites at once, and only the tester runs full suites/);
	assert.match(away, /Anything that would end in a merge, force push, delete or publish waits as a card \(a Decide\) for Ship/);
	assert.match(away, /returns them to Ship \(a Tidy set by Wrap up for me has its own rules and keeps the working day\)/);
	assert.match(away, /"Back to Ship"/);
	assert.match(stop, /^Rest \(stored as stop\): katy winds its team down/);
	assert.match(stop, /start no subagents, make no pushes, merges, lands, force pushes or PRs/i);
	assert.match(stop, /everything the next session needs is on disk/);
	assert.match(stop, /Only the pilot leaves Rest/);
	for (const rules of [here, away, stop]) assert.doesNotMatch(rules, /kill switch|away from the keyboard|\bWork\b|\bPlay\b/, "the old wording is gone");
});

test("the playbook describes Ship, Tidy and Rest, and the Tidy rule", () => {
	assert.match(PLAYBOOK, /### The pilot's presence: Ship, Tidy, Rest/);
	assert.match(PLAYBOOK, /\*\*Ship\*\* \(stored as `here`\), \*\*Tidy\*\* \(`away`\) and \*\*Rest\*\* \(`stop`\)/);
	assert.match(PLAYBOOK, /- \*\*Tidy\*\* \(`away`; set by the pilot by hand, by their AFK timer, or by Wrap up for me\): the pilot isn't watching/);
	assert.match(PLAYBOOK, /\*\*The Tidy rule\*\*: low-risk work only: reviews and checks, rebases, tests, docs, flaky-test fixes and cleanup\.\s+Nothing that needs the pilot's word \(merges, force pushes, deletes, publishing\), and start no build that will need\s+their word to land/);
	assert.match(PLAYBOOK, /`find-work` refuses any other with code `tidy-only`/);
	assert.match(PLAYBOOK, /\*\*Auto-assign in Tidy\*\*: fill idle roster slots yourself with that low-risk work, with no proposal and no approval/);
	assert.match(PLAYBOOK, /`started: <agent> on <work>`\. At most 2\s+agents run test suites at once, and only the tester runs full suites/);
	assert.match(PLAYBOOK, /In Ship nothing of this holds: a find-work proposal waits for the pilot's approval/);
	assert.match(PLAYBOOK, /\*\*No merge, force-push, delete or publish steps in Tidy\*\*: subagents stop before such a step and leave it as a card\s+for Ship\. While Tidy holds, `hook agent-brief` tells every subagent so/);
	assert.match(PLAYBOOK, /\*\*Blocked counts as idle in Tidy\*\*: a roster agent whose approval card has waited over 2 minutes is `blocked`/);
	assert.match(PLAYBOOK, /except a Tidy set by Wrap up for me \(`by: wrap-up`\), which keeps the working day/);
	assert.match(PLAYBOOK, /--title "Back to Ship"/);
	assert.match(PLAYBOOK, /saying "You're in Tidy; I'm carrying on with the work, low-risk only: …" in that thread/);
	assert.doesNotMatch(PLAYBOOK, /\*\*Stop\*\* \(the kill switch\)|While you were away|\*\*Work\*\*|\*\*Play\*\*/);
});

test("in Tidy, find-work offers and takes only the low-risk categories, marked auto (katy starts them itself); in Ship, all of them, by proposal", async () => {
	// The six with no effort narrow to tidy and tests; an effort's own list keeps only low-risk keys, else the kb tidy.
	assert.deepEqual(tidyOnly({ effort: null, heroPr: null, stage: null, mode: "none", categories: [...FIND_WORK] }).categories.map((c) => c.key), ["tidy", "tests"]);
	assert.deepEqual(tidyOnly({ effort: "e", heroPr: null, stage: "implement", mode: "effort", categories: [{ key: "build-it", label: "Build", hint: "h" }] }).categories.map((c) => c.key), ["tidy"]);
	for (const key of ["finish", "bugs", "shape", "pick"]) assert.ok(!TIDY_KEYS.has(key), `${key} isn't low-risk`);

	// A branch no effort claims: the default six.
	const hero = makeHero();
	spawnSync("git", ["-C", hero, "switch", "-q", "-c", "side"]);
	const cwd = { cwd: hero };
	const ship = (await runCommand("find-work-categories", {}, cwd)) as { categories: { key: string }[]; tidyOnly?: boolean };
	assert.deepEqual([ship.categories.length, ship.tidyOnly, (ship as { auto?: boolean }).auto], [6, undefined, undefined]);
	// In Ship a find-work request waits for a proposal and the pilot's approval: no auto on its answer or its request.
	const proposed = await runCommand("find-work", { agent: "ada-stone", category: "bugs", pilot: "test-pilot" }, cwd);
	assert.equal(proposed.auto, undefined);
	// An app can't ask for auto in Ship either: the param is no part of the request.
	const smuggled = await runCommand("find-work", { agent: "ada-stone", category: "finish", auto: "true", pilot: "test-pilot" }, cwd);
	assert.equal(smuggled.auto, undefined);
	await runCommand("presence", { presence: "tidy", pilot: "test-pilot", via: "brij" }, cwd);
	const tidy = (await runCommand("find-work-categories", {}, cwd)) as { categories: { key: string }[]; tidyOnly?: boolean; auto?: boolean };
	assert.deepEqual([tidy.categories.map((c) => c.key), tidy.tidyOnly, tidy.auto], [["tidy", "tests"], true, true]);
	// A category Tidy leaves out is refused; a low-risk one goes.
	await assert.rejects(runCommand("find-work", { agent: "ada-stone", category: "bugs", pilot: "test-pilot" }, cwd), (error: { code?: string; message?: string }) => error.code === "tidy-only" && /In Tidy katy's team does only low-risk work: the category is one of tidy, tests/.test(error.message ?? ""));
	const went = await runCommand("find-work", { agents: ["ada-stone"], category: "tests", pilot: "test-pilot" }, cwd);
	assert.equal(went.auto, true, "katy starts it itself: no proposal to approve");
	// The request katy is handed says so too, by its stored data (`auto`), with the Ship one before it saying nothing.
	const events = readFileSync(join(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" }).local, "katy", "log.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
	const asks = events.filter((e) => e.kind === "signal" && e.type === "request" && e.data.action === "find-work");
	assert.deepEqual(asks.map((e) => [e.data.category, e.data.auto]), [["bugs", undefined], ["finish", undefined], ["tests", "true"]]);
	// The auto path is code, not only rules text: a category Tidy leaves out can't be auto-started, in either form, and
	// nothing an app passes adds auto to a request.
	for (const ask of [{ agent: "ada-stone" }, { agents: ["ada-stone"] }]) {
		for (const category of ["bugs", "finish", "shape", "pick"]) {
			await assert.rejects(runCommand("find-work", { ...ask, category, auto: "true", pilot: "test-pilot" }, cwd), (error: { code?: string }) => error.code === "tidy-only", `${category} in Tidy`);
		}
	}
	const after = readFileSync(join(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" }).local, "katy", "log.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((e) => e.kind === "signal" && e.type === "request" && e.data.action === "find-work");
	assert.deepEqual(after.filter((e) => e.data.auto).map((e) => e.data.category), ["tests"], "only the low-risk request carries auto");
	assert.ok(after.every((e) => e.data.auto === undefined || TIDY_KEYS.has(e.data.category)));
	// Back in Ship, every category is offered again.
	await runCommand("presence", { presence: "ship", pilot: "test-pilot", via: "brij" }, cwd);
	assert.equal(((await runCommand("find-work-categories", {}, cwd)) as { categories: unknown[] }).categories.length, 6);
});

test("katy:presence and status carry each state's label and meaning; an older katy's stored value round-trips", async () => {
	const hero = makeHero();
	const cwd = { cwd: hero };
	const read = async () => (await runCommand("presence", {}, cwd)).presence as Record<string, any>;
	const none = await read();
	assert.equal(none.presence, "here");
	assert.deepEqual(none.label, PRESENCE_LABELS.here);
	assert.deepEqual(none.labels, PRESENCE_LABELS, "every presence's label, for an app's switch");

	// A presence signal as an older katy wrote it (the stored value, no label anywhere in the log) reads back as it was.
	const log = join(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" }).local, "katy", "log.jsonl");
	mkdirSync(dirname(log), { recursive: true });
	appendFileSync(log, `${JSON.stringify({ kind: "signal", id: "old-1", at: "2026-12-01T10:00:00.000Z", type: "presence", data: { presence: "away", from: "here" }, user: "test-pilot", via: "brij" })}\n`);
	const older = await read();
	assert.deepEqual([older.presence, older.from, older.by, older.label.name], ["away", "here", "test-pilot", "Tidy"]);
	assert.match(older.rules, /^Tidy/);
	const status = (await runCommand("status", {}, cwd)).presence as Record<string, any>;
	assert.deepEqual([status.presence, status.label.name, status.labels.stop.name], ["away", "Tidy", "Rest"]);

	// Set by its new name, it is stored by its old value: the log an older app or the state ref reads is unchanged.
	const rest = (await runCommand("presence", { presence: "rest", pilot: "test-pilot", via: "brij" }, cwd)) as Record<string, any>;
	assert.deepEqual([rest.presence.presence, rest.presence.from, rest.presence.label.name], ["stop", "away", "Rest"]);
	const ship = (await runCommand("presence", { presence: "ship", pilot: "test-pilot", via: "brij" }, cwd)) as Record<string, any>;
	assert.deepEqual([ship.presence.presence, ship.presence.label.name], ["here", "Ship"]);
	const stored = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((e) => e.kind === "signal" && e.type === "presence").map((e) => e.data.presence);
	assert.deepEqual(stored, ["away", "stop", "here"], "only stored values in the log");
});

test("a braindump section written under Rest's earlier name (Stop) is still replaced in place", () => {
	const hero = findHero(makeHero(), { ...process.env, NOSEDIVE_HERO: "" });
	const file = brainFile(hero);
	const section = (name: string, at: string) => [WIND_DOWN_START, `## ${WIND_DOWN_TITLE} (${name} at ${at})`, "", `Katy wrote this when the pilot pressed ${name}.`, "", "### In flight", "", "- Nothing.", "", "### Waiting on the pilot", "", "- No open Decide.", "", "### PRs and dives", "", "- None.", WIND_DOWN_END].join("\n");
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `before\n\n${section("Stop", "2026-12-14T10:00:00Z")}\n\nafter\n`);
	writeBraindump(hero, section("Rest", "2026-12-15T10:00:00Z"));
	const brain = readFileSync(file, "utf8");
	assert.equal(brain, `before\n\n${section("Rest", "2026-12-15T10:00:00Z")}\n\nafter\n`);
});

// Blocked counts as idle in Tidy (katy-rpc 1.26.57): an agent whose approval card has waited over 2 minutes is blocked;
// in Tidy a subagent fills its slot. And while Tidy holds, every subagent's brief says to stop before merge, force push,
// delete or publish, and leave it as a card for Ship.
test("a roster agent whose card has waited over 2 minutes is blocked; in Tidy a new subagent fills its slot, in Ship the roster stays full", async () => {
	const h = rosterHero();
	writeFileSync(join(h.dir, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss]\n");
	const cwd = { cwd: h.dir };
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, cwd);
	const pre = (tool: string, description: string) => JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: tool, tool_input: { description, prompt: "Do it.", subagent_type: "general-purpose" } });
	const hook = async (step: string, input: string) => (await runCommand("hook", { step, input }, cwd)) as Record<string, any>;
	assert.equal((await hook("agent-start", pre("t1", "ada-voss: rebase the branch"))).agent, "ada-voss");
	const katyDir = join(findHero(h.dir, { ...process.env, NOSEDIVE_HERO: "" }).local, "katy");
	const card = (agent: string, ago: number) => requestApproval(katyDir, { event: "PermissionRequest", tool: "Bash", command: "git push", summary: "push", label: "Bash", hint: "", grade: null, askRule: null, asker: agent, askerShort: agent, askerKind: "katy-subagent", agent, cwd: h.a, session: "s1", agentId: null, agentType: null, feat: null, dive: null }, { waitMs: 400_000, now: Date.now() - ago });
	const agents = async () => (await runCommand("agents", {}, cwd)) as { roster: { name: string; blocked: { card: string; since: string } | null }[] };

	// A card a minute old: not blocked yet.
	card("ada-voss", 60_000);
	assert.equal((await agents()).roster[0]!.blocked, null);
	// Over 2 minutes: blocked, naming the card; the card stays pending for the pilot.
	const old = card("ada-voss", 150_000);
	assert.deepEqual((await agents()).roster[0]!.blocked, { card: old.id, since: old.at });
	assert.equal(BLOCKED_AFTER_MS, 120_000);

	// In Ship the roster is full: the next subagent is denied as before, and nothing of Tidy's fills is read or written.
	assert.equal((await hook("agent-start", pre("t2", "write the docs"))).why, "full");
	const startedJson = () => JSON.parse(readFileSync(join(katyDir, "started.json"), "utf8")) as { tidyFills?: { card: string; blocked: string }[] };
	assert.equal(startedJson().tidyFills, undefined, "Ship records no fill");
	// In Tidy the blocked agent counts as idle: one subagent fills its slot, unnamed, told the Tidy rule and whose slot.
	await runCommand("presence", { presence: "tidy", pilot: "test-pilot", via: "brij" }, cwd);
	const filled = await hook("agent-start", pre("t3", "write the docs"));
	assert.equal(filled.why, "tidy-blocked");
	assert.doesNotMatch(filled.printed, /"permissionDecision":"deny"/);
	assert.match(filled.printed, /ada-voss is blocked on an approval card for over 2 minutes; in Tidy this subagent fills its slot \(filling for ada-voss\)/);
	assert.match(filled.printed, /never take its PR, branch or worktree; pick other Tidy work/);
	assert.match(filled.printed, /Stop before any merge, force push, delete or publish step/);
	assert.deepEqual(startedJson().tidyFills!.map((f) => [f.card, f.blocked]), [[old.id, "ada-voss"]], "recorded under the lock, by its card");
	const shown = (await runCommand("agents", {}, cwd)) as { fillers?: { filling: string; label: string; card: string }[] };
	assert.deepEqual(shown.fillers!.map((f) => [f.label, f.card]), [["filling for ada-voss", old.id]]);
	// One fill per blocked card: a second Agent call with the same single blocked card is denied full.
	assert.equal((await hook("agent-start", pre("t4", "write more docs"))).why, "full");
	// The card ends (it expires, or the pilot decides it): its fill is freed, and the agent is no longer blocked.
	expireApproval(katyDir, old.id);
	assert.equal(((await runCommand("agents", {}, cwd)) as { fillers?: unknown[] }).fillers, undefined);
	assert.equal((await agents()).roster[0]!.blocked, null, "blocked only while the card is pending");
	// A new card blocked over 2 minutes: one fill again, then full.
	card("ada-voss", 130_000);
	assert.equal((await hook("agent-start", pre("t5", "tidy the kb"))).why, "tidy-blocked");
	assert.equal((await hook("agent-start", pre("t6", "tidy more"))).why, "full");
	assert.equal(startedJson().tidyFills!.length, 1, "the ended card's fill is gone");
	h.done();
});

test("Wrap up's Tidy starts nothing new: no auto on find-work, and no blocked fill", async () => {
	const h = rosterHero();
	writeFileSync(join(h.dir, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss]\n");
	spawnSync("git", ["-C", h.dir, "switch", "-q", "-c", "side"]);
	const cwd = { cwd: h.dir };
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, cwd);
	const pre = (tool: string, description: string) => JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: tool, tool_input: { description, prompt: "Do it.", subagent_type: "general-purpose" } });
	const hook = async (step: string, input: string) => (await runCommand("hook", { step, input }, cwd)) as Record<string, any>;
	const local = findHero(h.dir, { ...process.env, NOSEDIVE_HERO: "" }).local;
	requestApproval(join(local, "katy"), { event: "PermissionRequest", tool: "Bash", command: "git push", summary: "push", label: "Bash", hint: "", grade: null, askRule: null, asker: "ada-voss", askerShort: "ada-voss", askerKind: "katy-subagent", agent: "ada-voss", cwd: h.a, session: "s1", agentId: null, agentType: null, feat: null, dive: null }, { waitMs: 400_000, now: Date.now() - 150_000 });
	// Tidy as End of day's Wrap up for me set it (as breaktime writes it).
	appendFileSync(join(local, "katy", "log.jsonl"), `${JSON.stringify({ kind: "signal", id: "wrap-1", at: new Date().toISOString(), type: "presence", data: { presence: "away", from: "here", by: "wrap-up" }, user: "wrap-up" })}\n`);
	const p = (await runCommand("presence", {}, cwd)).presence as { presence: string; by: string };
	assert.deepEqual([p.presence, p.by], ["away", "wrap-up"]);
	const cats = (await runCommand("find-work-categories", {}, cwd)) as { tidyOnly?: boolean; auto?: boolean };
	assert.deepEqual([cats.tidyOnly, cats.auto], [true, undefined], "low-risk only, but no auto");
	const asked = await runCommand("find-work", { agents: ["ada-voss"], category: "tests", pilot: "test-pilot" }, cwd);
	assert.equal(typeof asked.id, "string");
	assert.equal(asked.auto, undefined, "no auto");
	// ada-voss starts and its card (made 150 s ago, above) blocks it; the next subagent still finds the roster full.
	assert.equal((await hook("agent-start", pre("t1", "ada-voss: rebase the branch"))).agent, "ada-voss");
	assert.equal((await hook("agent-start", pre("t2", "write the docs"))).why, "full", "no blocked fill in Wrap up's Tidy");
	h.done();
});

test("while Tidy holds, agent-brief tells every subagent to stop before merge, force push, delete or publish; in Ship it doesn't", async () => {
	assert.match(TIDY_BRIEF, /^The pilot's presence is Tidy \(they aren't watching\): do only low-risk work .* Stop before any merge, force push, delete or publish step: leave it as a card for the pilot to settle in Ship/);
	assert.ok(agentBriefText("ada-voss", "s1", "d", null, true).endsWith(TIDY_BRIEF));
	assert.ok(!agentBriefText("ada-voss", "s1", "d").includes(TIDY_BRIEF));
	// With #147's command rules: a Tidy subagent, named, unnamed or whose name works elsewhere, gets both.
	for (const text of [agentBriefText("ada-voss", "s1", "d", null, true), unnamedBriefText(null, true), elsewhereBriefText("ada-voss", null, true)]) {
		assert.ok(text.includes(COMMAND_RULES) && text.endsWith(TIDY_BRIEF), text.slice(0, 80));
	}
	for (const text of [unnamedBriefText(), elsewhereBriefText("ada-voss")]) assert.ok(text.includes(COMMAND_RULES) && !text.includes(TIDY_BRIEF));
	const h = rosterHero();
	writeFileSync(join(h.dir, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart]\n");
	const cwd = { cwd: h.dir };
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, cwd);
	const pre = (tool: string, description: string) => JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: tool, tool_input: { description, prompt: "Do it.", subagent_type: "general-purpose" } });
	const sub = (agent: string) => JSON.stringify({ session_id: "s1", hook_event_name: "SubagentStart", agent_id: agent, agent_type: "general-purpose" });
	const hook = async (step: string, input: string) => (await runCommand("hook", { step, input }, cwd)) as Record<string, any>;
	await hook("agent-start", pre("t1", "ada-voss: build the page"));
	const ship = await hook("agent-brief", sub("a1"));
	assert.equal(ship.agent, "ada-voss");
	assert.ok(!ship.printed.includes(TIDY_BRIEF), "Ship: no Tidy rule");
	await runCommand("presence", { presence: "tidy", pilot: "test-pilot", via: "brij" }, cwd);
	await hook("agent-start", pre("t2", "milo-hart: rebase the branch"));
	const tidy = await hook("agent-brief", sub("a2"));
	assert.equal(tidy.agent, "milo-hart");
	assert.ok(JSON.parse(tidy.printed).hookSpecificOutput.additionalContext.endsWith(TIDY_BRIEF), "Tidy at brief time: the rule");
	h.done();
});

test("a Tidy fill binds to its subagent at agent-brief, holds the slot until that subagent stops, and fillers never stack when the agent blocks again", async () => {
	const h = rosterHero();
	writeFileSync(join(h.dir, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss]\n");
	const cwd = { cwd: h.dir };
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, cwd);
	const pre = (tool: string, description: string) => JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: tool, tool_input: { description, prompt: "Do it.", subagent_type: "general-purpose" } });
	// Claude Code's session transcript, and each subagent's transcript and meta file (naming its Agent call) under it.
	const tx = mkdtempSync(join(tmpdir(), "katy-fill-"));
	const session = join(tx, "s1.jsonl");
	writeFileSync(session, "");
	const subagent = (agent: string, tool: string) => {
		const file = join(tx, "s1", "subagents", `agent-${agent}.jsonl`);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, "");
		writeFileSync(file.replace(/\.jsonl$/, ".meta.json"), JSON.stringify({ toolUseId: tool, description: "d", agentType: "general-purpose", spawnDepth: 1 }));
		return file;
	};
	const sub = (event: string, agent: string, tool: string) => JSON.stringify({ session_id: "s1", hook_event_name: event, agent_id: agent, agent_type: "general-purpose", transcript_path: session, agent_transcript_path: subagent(agent, tool) });
	const hook = async (step: string, input: string) => (await runCommand("hook", { step, input }, cwd)) as Record<string, any>;
	const katyDir = join(findHero(h.dir, { ...process.env, NOSEDIVE_HERO: "" }).local, "katy");
	const card = (ago: number) => requestApproval(katyDir, { event: "PermissionRequest", tool: "Bash", command: "git push", summary: "push", label: "Bash", hint: "", grade: null, askRule: null, asker: "ada-voss", askerShort: "ada-voss", askerKind: "katy-subagent", agent: "ada-voss", cwd: h.a, session: "s1", agentId: null, agentType: null, feat: null, dive: null }, { waitMs: 400_000, now: Date.now() - ago });
	const fills = () => (JSON.parse(readFileSync(join(katyDir, "started.json"), "utf8")) as { tidyFills?: { card: string; blocked: string; agentId: string | null }[] }).tidyFills ?? [];
	const fillers = async () => ((await runCommand("agents", {}, cwd)) as { fillers?: { label: string; card: string; cardEnded: boolean; agentId: string | null }[] }).fillers;

	// ada-voss runs (its subagent started) and blocks on a card; in Tidy one subagent fills its slot.
	assert.equal((await hook("agent-start", pre("t1", "ada-voss: rebase the branch"))).agent, "ada-voss");
	assert.equal((await hook("agent-brief", sub("SubagentStart", "a1", "t1"))).agent, "ada-voss");
	await runCommand("presence", { presence: "tidy", pilot: "test-pilot", via: "brij" }, cwd);
	const first = card(150_000);
	assert.equal((await hook("agent-start", pre("t2", "write the docs"))).why, "tidy-blocked");
	assert.equal(fills()[0]!.agentId, null, "unbound until its subagent starts");

	// agent-brief binds the fill to its subagent (by its Agent call) and tells it whose slot it fills.
	const brief = await hook("agent-brief", sub("SubagentStart", "f1", "t2"));
	assert.deepEqual([brief.agent, brief.why], [null, "tidy-fill"]);
	assert.match(JSON.parse(brief.printed).hookSpecificOutput.additionalContext, /You fill the slot of ada-voss, blocked on an approval card/);
	assert.deepEqual(fills().map((f) => [f.card, f.blocked, f.agentId]), [[first.id, "ada-voss", "f1"]]);

	// The card is decided and ada-voss blocks on a new one: the first filler still runs, so no second fills the slot.
	expireApproval(katyDir, first.id);
	const second = card(130_000);
	assert.equal((await hook("agent-start", pre("t3", "tidy the kb"))).why, "full", "no stacked filler while the first runs");
	assert.deepEqual(fills().map((f) => f.agentId), ["f1"]);
	assert.deepEqual((await fillers())!.map((f) => [f.label, f.card, f.cardEnded, f.agentId]), [["filling for ada-voss (card ended)", first.id, true, "f1"]]);

	// The filler stops: its slot frees, and the next subagent fills it for the new card.
	await hook("agent-stop", sub("SubagentStop", "f1", "t2"));
	assert.deepEqual(fills(), [], "freed when the filler stops");
	assert.equal(await fillers(), undefined);
	assert.equal((await hook("agent-start", pre("t4", "tidy the kb"))).why, "tidy-blocked");
	assert.deepEqual(fills().map((f) => [f.card, f.blocked]), [[second.id, "ada-voss"]]);
	rmSync(tx, { recursive: true, force: true });
	h.done();
});
