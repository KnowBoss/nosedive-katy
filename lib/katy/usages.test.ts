import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { COMMANDS } from "./commands.ts";
import { frontMatter } from "./hero.ts";
import { PERF_USAGE } from "./perf.ts";

const kb = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "kb");
const actions = readdirSync(kb).map((file) => readFileSync(join(kb, file), "utf8")).filter((text) => frontMatter(text, "kind") === "action");

test("each action doc's usages are the ones katy's command serves", () => {
	for (const text of actions) {
		const name = frontMatter(text, "name")!;
		const usages = [...text.matchAll(/^ {4}- (.+)$/gm)].map((match) => match[1]!);
		if (name === "rpc") continue;
		// katy:perf is the CLI's own, never served over the rpc: its doc lists its one usage.
		if (name === "perf") {
			assert.deepEqual(usages, [PERF_USAGE], "perf's usages");
			continue;
		}
		const command = COMMANDS.find((each) => each.name === name);
		assert.ok(command, `katy has a command ${name}`);
		assert.deepEqual(usages, [...command.usage.split(" | "), ...(command.cliUsage?.split(" | ") ?? [])], `${name}'s usages`);
	}
});

// nosedive-core's own usage matcher, from the checkout `npm run core-types` makes (tsconfig's paths name the same two).
const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const coreJs = [...(process.env.NOSEDIVE_CORE_DIR ? [join(process.env.NOSEDIVE_CORE_DIR, "dist", "core.js")] : []), join(repo, "..", "nosedive-core", "dist", "core.js"), join(repo, "..", "core", "dist", "core.js")].find((path) => existsSync(path));
type MatchUsage = (usages: string[], argv: string[]) => { index: number; args: Record<string, unknown> };
const matchUsage = async (): Promise<MatchUsage> => {
	assert.ok(coreJs, "nosedive-core is built next to this checkout: run `npm run core-types`");
	return ((await import(pathToFileURL(coreJs).href)) as { i01a1335482437c9eb145885f65f12aa1: MatchUsage }).i01a1335482437c9eb145885f65f12aa1;
};

test("core's parser reads every katy usage", async () => {
	const match = await matchUsage();
	for (const command of COMMANDS) {
		const usages = [...command.usage.split(" | "), ...(command.cliUsage?.split(" | ") ?? [])];
		// No argv matches a usage that parses; a usage core can't read throws its grammar error instead.
		assert.throws(() => match(usages, ["\u0000"]), /^Error: no usage matches /, `${command.name}: ${command.usage}`);
	}
});

test("core's parser reads katy:perf's usage, its args named as perfReport reads them", async () => {
	const match = await matchUsage();
	assert.deepEqual(match([PERF_USAGE], ["perf", "--commands", "efforts,thread", "--warm", "0"]).args, { commands: "efforts,thread", warm: "0" });
});

test("core's parser sends each pr form to its usage", async () => {
	const match = await matchUsage();
	const usages = COMMANDS.find((each) => each.name === "pr")!.usage.split(" | ");
	const at = (argv: string) => {
		const { index, args } = match(usages, argv.split(" "));
		return { usage: usages[index], args };
	};
	assert.equal(at("pr").usage, "pr [--refresh]");
	assert.equal(at("pr --list").usage, "pr --list");
	assert.equal(at("pr --ensure --dry-run").usage, "pr --ensure [--dry-run] [--overview <file>]");
	assert.deepEqual(at("pr --ready-check"), { usage: "pr --ready-check [--effort <name>]", args: { readyCheck: true, effort: undefined } });
	assert.deepEqual(at("pr --ready-check owner/name#80 81"), { usage: "pr <ref>... --ready-check", args: { readyCheck: true, ref: ["owner/name#80", "81"] } });
	assert.deepEqual(at("pr owner/name#80 --ready-check"), { usage: "pr <ref>... --ready-check", args: { readyCheck: true, ref: ["owner/name#80"] } });
	assert.deepEqual(at("pr --ready-check https://github.com/owner/name/pull/80"), { usage: "pr <ref>... --ready-check", args: { readyCheck: true, ref: ["https://github.com/owner/name/pull/80"] } });
});

test("core's parser sends effort --new with --lead, or its older alias --pilot, to the one usage", async () => {
	const match = await matchUsage();
	const usages = COMMANDS.find((each) => each.name === "effort")!.usage.split(" | ");
	const at = (argv: string) => {
		const { index, args } = match(usages, argv.split(" "));
		return { usage: usages[index], lead: args.lead, pilot: args.pilot };
	};
	const usage = "effort --new <name> [--branch <branch>] [--lead <lead>] [--pilot <pilot>] [--from <effort>]";
	assert.deepEqual(at("effort --new alpha --lead sam"), { usage, lead: "sam", pilot: undefined });
	assert.deepEqual(at("effort --new alpha --pilot sam"), { usage, lead: undefined, pilot: "sam" }, "the old usage still parses");
	assert.deepEqual(at("effort --new alpha"), { usage, lead: undefined, pilot: undefined });
});

test("core's parser sends say and ask with --text-file to their file usage, ask's options still arguments", async () => {
	const match = await matchUsage();
	const usagesOf = (name: string) => { const command = COMMANDS.find((each) => each.name === name)!; return [...command.usage.split(" | "), ...command.cliUsage!.split(" | ")]; };
	const say = usagesOf("say");
	assert.equal(match(say, ["say", "s1", "hello", "--reply-to", "m1"]).index, 0);
	const fromFile = match(say, ["say", "s1", "--text-file", "/tmp/msg.md", "--reply-to", "m1"]);
	assert.equal(fromFile.index, 1);
	assert.deepEqual([fromFile.args.textFile, fromFile.args.replyTo, fromFile.args.text], ["/tmp/msg.md", "m1", undefined]);
	assert.equal(match(say, ["say", "s1", "--text-file", "-"]).args.textFile, "-");
	assert.throws(() => match(say, ["say", "s1", "stray", "--text-file", "/tmp/msg.md"]), /no usage matches/, "a text and a file together match neither");
	const ask = usagesOf("ask");
	assert.equal(match(ask, ["ask", "s1", "Ship?", "Yes", "No"]).index, 0);
	const asked = match(ask, ["ask", "s1", "--text-file", "q.md", "Yes", "Hold off", "--recommended", "Yes"]);
	assert.equal(asked.index, 1);
	assert.deepEqual([asked.args.textFile, asked.args.options, asked.args.question], ["q.md", ["Yes", "Hold off"], undefined]);
	// The file forms are the CLI's alone: the usage the rpc's ready event lists for an app has no --text-file.
	for (const name of ["say", "ask", "propose", "close", "handoff"]) assert.doesNotMatch(COMMANDS.find((each) => each.name === name)!.usage, /--text-file/, `${name}'s rpc usage`);
});

test("core's parser sends propose, close and handoff with --text-file to their file usage", async () => {
	const match = await matchUsage();
	const usagesOf = (name: string) => { const command = COMMANDS.find((each) => each.name === name)!; return [...command.usage.split(" | "), ...command.cliUsage!.split(" | ")]; };
	const propose = usagesOf("propose");
	assert.equal(match(propose, ["propose", "s1", "Fix it", "--thread", "t1"]).index, 0);
	const proposed = match(propose, ["propose", "s1", "--text-file", "say.md", "--thread", "t1"]);
	assert.equal(proposed.index, 1);
	assert.deepEqual([proposed.args.textFile, proposed.args.thread, proposed.args.text], ["say.md", "t1", undefined]);
	assert.throws(() => match(propose, ["propose", "s1", "stray", "--text-file", "say.md"]), /no usage matches/, "a text and a file together match neither");
	const close = usagesOf("close");
	assert.equal(match(close, ["close", "s1", "t1", "--finding", "Done."]).index, 0);
	assert.equal(match(close, ["close", "t1", "--pilot", "p"]).index, 1);
	const closed = match(close, ["close", "s1", "t1", "--text-file", "say.md", "--since", "m1"]);
	assert.equal(closed.index, 2);
	assert.deepEqual([closed.args.session, closed.args.thread, closed.args.textFile, closed.args.since, closed.args.finding], ["s1", "t1", "say.md", "m1", undefined]);
	assert.throws(() => match(close, ["close", "s1", "t1", "--text-file", "say.md", "--finding", "Done."]), /no usage matches/, "a finding and a file together match neither");
	const handoff = usagesOf("handoff");
	assert.equal(match(handoff, ["handoff", "notes", "--from", "x"]).index, 0);
	const handed = match(handoff, ["handoff", "--text-file", "handoff.md", "--from", "x"]);
	assert.equal(handed.index, 1);
	assert.deepEqual([handed.args.textFile, handed.args.from, handed.args.text], ["handoff.md", "x", undefined]);
});

test("core's parser binds watch-pr's args as the command reads them", async () => {
	const match = await matchUsage();
	const usages = COMMANDS.find((each) => each.name === "watch-pr")!.usage.split(" | ");
	const at = (argv: string[]) => {
		const { index, args } = match(usages, argv);
		return { usage: usages[index], args: Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined)) };
	};
	assert.deepEqual(at(["watch-pr", "https://github.com/acme/widgets/pull/42", "--katy-thread", "t1", "--thread", "r5", "--asked", "octocat", "--days", "2"]), { usage: usages[0], args: { url: "https://github.com/acme/widgets/pull/42", katyThread: "t1", thread: "r5", asked: "octocat", days: "2" } });
	assert.deepEqual(at(["watch-pr", "--list"]), { usage: "watch-pr --list", args: { list: true } });
	assert.deepEqual(at(["watch-pr", "--drop", "0123abcd"]), { usage: "watch-pr --drop <watch>", args: { drop: "0123abcd" } });
	assert.deepEqual(at(["watch-pr", "https://github.com/acme/widgets/pull/42"]), { usage: usages[0], args: { url: "https://github.com/acme/widgets/pull/42" } });
	assert.deepEqual(at(["watch-pr", "--mine", "on"]), { usage: "watch-pr --mine <state>", args: { mine: "on" } });
	assert.deepEqual(at(["watch-pr", "--drop", "0123abcd", "--katy-thread", "t1"]), { usage: "watch-pr --drop <watch> --katy-thread <id>", args: { drop: "0123abcd", katyThread: "t1" } });
	assert.deepEqual(at(["watch-pr", "--follow-effort", "alpha", "--katy-thread", "t1"]), { usage: "watch-pr --follow-effort <effort> --katy-thread <id>", args: { followEffort: "alpha", katyThread: "t1" } });
	assert.deepEqual(at(["watch-pr", "--unfollow-effort", "alpha", "--katy-thread", "t1"]), { usage: "watch-pr --unfollow-effort <effort> --katy-thread <id>", args: { unfollowEffort: "alpha", katyThread: "t1" } });
});

test("core's parser sends agent --waiting to its own usage, with what the agent waits on", async () => {
	const match = await matchUsage();
	const usages = COMMANDS.find((each) => each.name === "agent")!.usage.split(" | ");
	const at = (argv: string[]) => {
		const { index, args } = match(usages, argv);
		return { usage: usages[index], args: Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined)) };
	};
	assert.deepEqual(at(["agent", "ada-voss", "--waiting", "CI on 1c4dcf6"]), { usage: "agent <name> --waiting <what>", args: { name: "ada-voss", waiting: "CI on 1c4dcf6" } });
	assert.deepEqual(at(["agent", "ada-voss", "--done"]), { usage: "agent <name> --done", args: { name: "ada-voss", done: true } });
	assert.equal(at(["agent", "ada-voss", "--worktree", "/w"]).usage, usages[0]);
});

test("core's parser sends agent --job to the job seat usages, claim and free", async () => {
	const match = await matchUsage();
	const usages = COMMANDS.find((each) => each.name === "agent")!.usage.split(" | ");
	const at = (argv: string[]) => {
		const { index, args } = match(usages, argv);
		return { usage: usages[index], args: Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined && v !== false && v !== null)) };
	};
	const claim = at(["agent", "--job", "j1", "--title", "build: seats", "--seat", "ada-voss", "--thread", "t-1", "--harness", "codex", "--pid", "4242"]);
	assert.equal(claim.usage, "agent --job <id> --title <title> [--seat <name>] [--thread <id>] [--harness <name>] [--pid <pid>]");
	assert.deepEqual(claim.args, { job: "j1", title: "build: seats", seat: "ada-voss", thread: "t-1", harness: "codex", pid: "4242" });
	assert.deepEqual(at(["agent", "--job", "j1", "--done"]), { usage: "agent --job <id> --done", args: { job: "j1", done: true } });
	assert.equal(at(["agent", "ada-voss", "--done"]).usage, "agent <name> --done");
});

test("core's parser sends worktrees --audit with directories to its own usage", async () => {
	const match = await matchUsage();
	const usages = COMMANDS.find((each) => each.name === "worktrees")!.usage.split(" | ");
	const at = (argv: string[]) => {
		const { index, args } = match(usages, argv);
		return { usage: usages[index], args };
	};
	assert.deepEqual(at(["worktrees", "--audit"]), { usage: "worktrees --audit [--json]", args: { audit: true, json: false } });
	assert.deepEqual(at(["worktrees", "/home/x/scratch", "/tmp/one", "--audit", "--json"]), { usage: "worktrees <dirs>... --audit [--json]", args: { dirs: ["/home/x/scratch", "/tmp/one"], audit: true, json: true } });
	assert.deepEqual(at(["worktrees", "--audit", "/home/x/scratch"]).args.dirs, ["/home/x/scratch"], "a directory after --audit is read too");
});

test("usages keep nosedive's grammar: `...` only after an <argument> or a --family:<key>", () => {
	for (const command of COMMANDS) {
		for (const usage of [...command.usage.split(" | "), ...(command.cliUsage?.split(" | ") ?? [])]) {
			for (const match of usage.matchAll(/(\S+)\.\.\./g)) {
				const before = match[1]!;
				const ok = /^<[a-z-]+>$/.test(before) || /^\[--[a-z-]+:<[a-z-]+> <[a-z-]+>\]$/.test(`${usage.slice(usage.lastIndexOf("[", match.index!), match.index! + before.length)}`);
				assert.ok(ok, `${usage}: \`...\` follows ${before}`);
			}
		}
	}
});
