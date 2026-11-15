import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import * as nosediveCore from "nosedive-core";
import type { Cape, Ctx } from "nosedive-core";
import { handleLine, katyActions, katyRunnable, mayList, MAX_BODY_CHARS, MAX_SEARCH_LIMIT, RUN_NEEDS_SIGN_IN, serveMcp, TOOLS } from "./ifa21dbf1b6885f5aa647d78de6e60b0e.ts";

/** The running core is itself a cape: its docs and kinds are what a hero's listing is made from. */
const coreCape = nosediveCore as unknown as Cape;
const TOOLBOX_REPO = "01a1dc3e-87f7-7f23-ad4d-8f8791784158";
const TOOLBOX_ROOT = "01a1dc3e-87f8-7d9b-b491-7605bde29d71";
const HAMMER = "01a1dc3e-87f9-779e-b9c4-28f1ac3c955e";
const IDLE = "01a1dc3e-87fa-74a2-8492-12455a9faabc";
const JUMP = "01a1dc3e-87fb-7663-94ee-fd791a4e7562";
const WORK_REPO = "01a1dc3e-87fc-7b21-9e15-81c1b843153e";
const WORK_ROOT = "01a1dc3e-87fd-74e8-a4e6-b8f902866820";
const CHISEL = "01a1dc3e-87fe-78df-b7ad-ff77ec2f3ec5";

const CORE = "01a1336b-c0b8-7cde-b7c6-285196062297";
const HERO = "01a1dc31-bb61-72ab-8cb2-2581bf2f192d";
const SOURCE = "01a1dc31-bb62-7ccc-afc6-e502a161144e";
const LOCAL = "01a1dc31-bb63-7a1d-83c2-17e4fe066e30";
const ALPHA_ROOT = "01a1dc31-bb64-78fe-b4b2-4cec680fbd46";
const ALPHA = "01a1dc31-bb65-7e5f-9357-ff5ced90963f";
const BETA_ROOT = "01a1dc31-bb66-7d73-8bbf-4933a9418bfd";
const BETA = "01a1dc31-bb67-7cdc-b01c-2ae3bf50b22c";
const EQUIPMENT = "01a1dc31-bb68-743f-81c9-a1a8968e3613";
const MANUAL = "01a1dc31-bb69-785e-a0d1-30abc73de09f";
const SHARED = "01a1dc31-bb6a-7e6c-98bd-5f3d241b06b8";
const BIG = "01a1dc31-bb6b-7f15-9b6f-7ea472a4a6a5";
const GONE = "01a1dc31-bb6c-7bab-9184-5b8cb5a3dc45";

function git(args: string[], cwd: string): string {
	const result = spawnSync("git", args, { cwd, encoding: "utf8" });
	if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${(result.stderr || result.stdout).trim()}`);
	return result.stdout.trim();
}

function gitRepo(dir: string, files: Record<string, string>): string {
	mkdirSync(dir, { recursive: true });
	git(["init", "-q", "-b", "main"], dir);
	for (const [file, contents] of Object.entries(files)) {
		const path = join(dir, file);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, contents);
	}
	git(["add", "-A"], dir);
	git(["-c", "user.name=Katy Test", "-c", "user.email=katy@example.test", "commit", "-q", "-m", "fixture"], dir);
	return dir;
}

function bareOrigin(root: string, name: string, files: Record<string, string>): string {
	const work = gitRepo(join(root, `${name}-work`), files);
	const origin = join(root, `${name}.git`);
	git(["clone", "-q", "--bare", work, origin], root);
	return origin;
}

function doc(id: string, kind: string, name: string, gist: string, body: string, links = ""): string {
	return `---\nkind: ${kind}\nid: ${id}\nname: ${name}\ngist: ${JSON.stringify(gist)}\n${links}---\n\n# ${name}\n\n${body}\n`;
}

function rootDoc(id: string, kind: string, name: string, links = ""): string {
	return `---\nkind: ${kind}\nid: ${id}\nname: ${name}\ngist: ${JSON.stringify(`${name} root`)}\nscopes:\n  - ${CORE}:\n      canonical: true\n${links}---\n\n# ${name}\n`;
}

/** An action of a cape, which documents each usage but has no code. */
function actionDoc(id: string, name: string, gist: string, usages: string[]): string {
	const meta = usages.length ? `meta:\n  usages:\n${usages.map((usage) => `    - ${JSON.stringify(usage)}\n`).join("")}` : "";
	return `---\nkind: action\nid: ${id}\nname: ${name}\ngist: ${JSON.stringify(gist)}\nscopes:\n  - ${CORE}:\n      canonical: true\n${meta}---\n\n# ${name}\n`;
}

function repoDoc(id: string, name: string, origin: string): string {
	return `---\nkind: repo\nid: ${id}\nname: ${name}\ngist: ${JSON.stringify(`${name} test repo`)}\nmeta:\n  trunk: main\n  remotes:\n    origin: ${JSON.stringify(origin)}\n---\n\n# ${name}\n`;
}

function seededFiles(root: string, docs: Record<string, string>): Record<string, string> {
	return {
		".nosedive/config.yaml": `id: ${root}\nworkspace: ./workspace\nroots:\n  - kb/${root}.md\n`,
		".nosedive/kinds/.keep": "",
		".nosedive/repos/.keep": "",
		...docs,
	};
}

type Fixture = Ctx & { lines: string[] };

/** A hero over two seeded repos that both hold SHARED, one repo that cannot be fetched, and a doc too long to return whole. */
function fixture(t: TestContext, withCapes = false): Fixture {
	const temp = mkdtempSync(join(tmpdir(), "katy-mcp-"));
	t.after(() => rmSync(temp, { recursive: true, force: true }));
	const previousUser = process.env.NOSEDIVE_USER_DIR;
	process.env.NOSEDIVE_USER_DIR = join(temp, "user");
	t.after(() => {
		if (previousUser === undefined) delete process.env.NOSEDIVE_USER_DIR;
		else process.env.NOSEDIVE_USER_DIR = previousUser;
	});

	// With capes, alpha wears a toolbox cape and a work cape, both registered in alpha and in the hero.
	const toolbox = withCapes ? bareOrigin(temp, "toolbox", seededFiles(TOOLBOX_ROOT, {
		[`kb/${TOOLBOX_ROOT}.md`]: rootDoc(TOOLBOX_ROOT, "cape", "toolbox"),
		[`kb/${HAMMER}.md`]: actionDoc(HAMMER, "hammer", "Drives a nail", ["hammer <nail>", "hammer --all"]),
		[`kb/${IDLE}.md`]: actionDoc(IDLE, "idle", "Documents no usage", []),
		[`kb/${JUMP}.md`]: actionDoc(JUMP, "jump", "A work-loop name in another cape", ["jump <thing>"]),
	})) : "";
	const work = withCapes ? bareOrigin(temp, "nosedive-work", seededFiles(WORK_ROOT, {
		[`kb/${WORK_ROOT}.md`]: rootDoc(WORK_ROOT, "cape", "work"),
		[`kb/${CHISEL}.md`]: actionDoc(CHISEL, "chisel", "An action of the work cape", ["chisel <stone>"]),
	})) : "";
	const capeRepos = withCapes ? { [TOOLBOX_REPO]: repoDoc(TOOLBOX_REPO, "toolbox", toolbox), [WORK_REPO]: repoDoc(WORK_REPO, "nosedive-work", work) } : {};
	const wears = (id: string) => `  - .nosedive/repos/${id}.md:\n      rel: tools.cape\n`;
	const alpha = bareOrigin(temp, "alpha", seededFiles(ALPHA_ROOT, {
		...Object.fromEntries(Object.entries(capeRepos).map(([id, text]) => [`.nosedive/repos/${id}.md`, text])),
		[`kb/${ALPHA_ROOT}.md`]: rootDoc(ALPHA_ROOT, "hero", "alpha-home", withCapes ? `links:\n${wears(TOOLBOX_REPO)}${wears(WORK_REPO)}` : ""),
		[`kb/${EQUIPMENT}.md`]: doc(EQUIPMENT, "supply", "repair-kit", "Repair kits sit above the workbench", `Use the labeled case. See the [maintenance manual](${MANUAL}.md).`),
		[`kb/${MANUAL}.md`]: doc(MANUAL, "memo", "maintenance-manual", "How equipment is maintained", "Inspection schedule and spare parts."),
		[`kb/${SHARED}.md`]: doc(SHARED, "memo", "shared-alpha", "The alpha copy of a shared doc", "Alpha explains the lanterns."),
		[`kb/${BIG}.md`]: doc(BIG, "memo", "big-ledger", "A very long ledger", `ledger ${"x".repeat(MAX_BODY_CHARS + 100)}`),
	}));
	const beta = bareOrigin(temp, "beta", seededFiles(BETA_ROOT, {
		[`kb/${BETA_ROOT}.md`]: rootDoc(BETA_ROOT, "hero", "beta-home"),
		[`kb/${SHARED}.md`]: doc(SHARED, "memo", "shared-beta", "The beta copy of a shared doc", "Beta explains the lanterns."),
	}));
	const sourceLinks = `links:\n  - self/${LOCAL}.md:\n      rel: supports\n  - ${JSON.stringify(`${ALPHA}:kb/${EQUIPMENT}.md`)}:\n      rel: cross\n`;
	const hero = gitRepo(join(temp, "hero"), {
		".nosedive/config.yaml": `id: ${HERO}\nworkspace: ./workspace\nroots:\n  - self/${HERO}.md\n`,
		".nosedive/kinds/.keep": "",
		[`.nosedive/repos/${ALPHA}.md`]: repoDoc(ALPHA, "alpha", alpha),
		[`.nosedive/repos/${BETA}.md`]: repoDoc(BETA, "beta", beta),
		[`.nosedive/repos/${GONE}.md`]: repoDoc(GONE, "gone", join(temp, "gone.git")),
		...Object.fromEntries(Object.entries(capeRepos).map(([id, text]) => [`.nosedive/repos/${id}.md`, text])),
		[`self/${HERO}.md`]: rootDoc(HERO, "hero", "test-hero"),
		[`self/${SOURCE}.md`]: doc(SOURCE, "memo", "source-map", "Links local and reached records", "Map notes.", sourceLinks),
		[`self/${LOCAL}.md`]: doc(LOCAL, "memo", "local-record", "A local target", "Local details."),
	});
	const lines: string[] = [];
	return { cwd: hero, out: (text) => lines.push(text), err: () => undefined, stdin: async () => "", capes: [], lines };
}

type Reply = { jsonrpc: string; id: unknown; result?: any; error?: { code: number; message: string } };

/** Feeds lines to the server and returns what it wrote, asserting that every output line is one JSON object. */
async function exchange(ctx: Fixture, input: string[]): Promise<Reply[]> {
	ctx.lines.length = 0;
	await serveMcp(ctx, (async function* () { yield* input; })());
	return ctx.lines.map((line) => {
		assert.ok(!line.includes("\n"), "one reply is one line");
		const reply = JSON.parse(line) as Reply;
		assert.equal(reply.jsonrpc, "2.0");
		return reply;
	});
}

const request = (id: number, method: string, params?: unknown) => JSON.stringify({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
const call = (id: number, name: string, args?: unknown) => request(id, "tools/call", { name, ...(args === undefined ? {} : { arguments: args }) });
const textOf = (reply: Reply): string => reply.result.content[0].text;

test("the protocol layer answers initialize, ping, tools/list, unknown methods and bad lines", async (t) => {
	const ctx = fixture(t);
	const replies = await exchange(ctx, [
		request(1, "initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "0" } }),
		JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
		"",
		request(2, "ping"),
		request(3, "tools/list"),
		request(4, "resources/list"),
		"{not json",
		request(5, "ping"),
		"[1]",
	]);
	assert.deepEqual(replies.map((reply) => reply.id), [1, 2, 3, 4, null, 5, null], "a notification and a blank line get no reply");
	assert.equal(replies[0]!.result.protocolVersion, "2025-03-26");
	assert.deepEqual(replies[0]!.result.capabilities, { tools: { listChanged: false } });
	assert.equal(replies[0]!.result.serverInfo.name, "katy");
	assert.deepEqual(replies[1]!.result, {});
	assert.equal(replies[3]!.error?.code, -32601);
	assert.match(replies[3]!.error!.message, /resources\/list/);
	assert.equal(replies[4]!.error?.code, -32700, "malformed JSON is a parse error");
	assert.deepEqual(replies[5]!.result, {}, "the server keeps going after bad input");
	assert.equal(replies[6]!.error?.code, -32600);

	const [first] = await exchange(ctx, [request(1, "initialize", { protocolVersion: "1999-01-01" })]);
	assert.equal(first!.result.protocolVersion, "2025-06-18", "an unknown protocol version gets the newest one");

	const tools = replies[2]!.result.tools as { name: string; description: string; inputSchema: any }[];
	assert.deepEqual(tools.map((tool) => tool.name), ["status", "search", "read", "actions", "run"]);
	assert.deepEqual(tools.map((tool) => tool.name), TOOLS.map((tool) => tool.name));
	assert.match(tools[1]!.description, /katy_read/, "a description names another tool as OpenCode shows it: server, then tool");
	assert.match(tools[2]!.inputSchema.properties.quid.description, /katy_search/);
	for (const tool of tools) {
		assert.ok(tool.description.length > 20 && tool.description.length < 220, `${tool.name} has a short description`);
		assert.equal(tool.inputSchema.type, "object");
		assert.equal(tool.inputSchema.additionalProperties, false);
	}
	assert.deepEqual(tools[0]!.inputSchema.properties, {});
	assert.deepEqual(Object.keys(tools[1]!.inputSchema.properties), ["query", "repo", "exclude", "limit"]);
	assert.deepEqual(tools[1]!.inputSchema.required, ["query"]);
	assert.deepEqual(tools[1]!.inputSchema.properties.exclude.items, { type: "string" });
	assert.equal(tools[1]!.inputSchema.properties.limit.maximum, MAX_SEARCH_LIMIT);
	assert.deepEqual(Object.keys(tools[2]!.inputSchema.properties), ["quid", "repo"]);
	assert.deepEqual(tools[2]!.inputSchema.required, ["quid"]);
	assert.deepEqual(Object.keys(tools[3]!.inputSchema.properties), ["repo", "action"]);
	assert.equal(tools[3]!.inputSchema.required, undefined, "both inputs are optional");
	assert.equal(tools[3]!.inputSchema.properties.repo.type, "string");
	assert.equal(tools[3]!.inputSchema.properties.action.type, "string");
	assert.match(tools[3]!.description, /^List the nosedive actions that may be run in a repo/);
});

test("the status tool names reached repos with counts, unreached repos with why, and the refresh time", async (t) => {
	const ctx = fixture(t);
	const [reply] = await exchange(ctx, [call(1, "status")]);
	assert.equal(reply!.result.isError, false);
	const lines = textOf(reply!).split("\n");
	assert.equal(lines[0], "hero test-hero");
	assert.match(lines[1]!, /^index refreshed \d{4}-\d\d-\d\dT[\d:.]+Z$/);
	assert.equal(lines[2], "reached repos 3");
	assert.deepEqual(lines.slice(3, 6), [
		`- repo=test-hero quid=${HERO} docs=6`,
		`- repo=alpha quid=${ALPHA} docs=5`,
		`- repo=beta quid=${BETA} docs=2`,
	]);
	assert.equal(lines[6], "unreached repos 1");
	assert.match(lines[7]!, new RegExp(`^- repo=gone quid=${GONE} reason: cannot fetch gone`));
});

test("the search tool ranks docs, cites each one the same way, and honors repo, exclude and limit", async (t) => {
	const ctx = fixture(t);
	const [plain, scoped, excluded, limited, none] = await exchange(ctx, [
		call(1, "search", { query: "repair kits" }),
		call(2, "search", { query: "lanterns", repo: "beta" }),
		call(3, "search", { query: "lanterns", exclude: [SHARED] }),
		call(4, "search", { query: "lanterns", limit: 1 }),
		call(5, "search", { query: "zebra" }),
	]);
	const lines = textOf(plain!).split("\n");
	assert.equal(lines[0], '1 docs match "repair kits", best first');
	assert.equal(lines[1], `1. repo=alpha quid=${EQUIPMENT} path=kb/${EQUIPMENT}.md`);
	assert.equal(lines[2], "   kind=supply name=repair-kit");
	assert.equal(lines[3], "   gist: Repair kits sit above the workbench");
	assert.match(lines[4]!, /^ {3}excerpt: .*[Rr]epair/);

	const scopedLines = textOf(scoped!).split("\n");
	assert.deepEqual(scopedLines.slice(0, 4), [
		'1 docs match "lanterns", best first',
		`1. repo=beta quid=${SHARED} path=kb/${SHARED}.md`,
		"   kind=memo name=shared-beta",
		"   gist: The beta copy of a shared doc",
	]);
	assert.match(scopedLines[4]!, /^ {3}excerpt: .*\[[Ll]anterns\]/);

	assert.match(textOf(excluded!), /^no docs match "lanterns"/, "excluding the quid removes it from every repo");
	assert.equal(excluded!.result.isError, false);
	assert.equal(textOf(limited!).split("\n")[0], '1 docs match "lanterns", best first');
	assert.match(textOf(none!), /^no docs match "zebra"/);
});

test("the read tool returns the doc as written with its links, and asks for a repo when a quid is in two", async (t) => {
	const ctx = fixture(t);
	const [read, local, bare, named, wrong, missing, big] = await exchange(ctx, [
		call(1, "read", { quid: EQUIPMENT }),
		call(2, "read", { quid: SOURCE }),
		call(3, "read", { quid: SHARED }),
		call(4, "read", { quid: SHARED, repo: "beta" }),
		call(5, "read", { quid: MANUAL, repo: "beta" }),
		call(6, "read", { quid: "01a1dc31-0000-7000-8000-000000000000" }),
		call(7, "read", { quid: BIG }),
	]);
	const text = textOf(read!);
	assert.equal(read!.result.isError, false);
	assert.ok(text.startsWith(`doc repo=alpha quid=${EQUIPMENT} path=kb/${EQUIPMENT}.md\nkind=supply name=repair-kit\ngist: Repair kits sit above the workbench\nfront matter:\nkind: supply\nid: ${EQUIPMENT}\n`));
	assert.ok(text.includes(`body:\n\n# repair-kit\n\nUse the labeled case. See the [maintenance manual](${MANUAL}.md).\n`), "the body is as written");
	assert.ok(text.includes(`links out 1\n- rel=inline repo=alpha quid=${MANUAL} path=kb/${MANUAL}.md name=maintenance-manual gist: How equipment is maintained\n`));
	assert.ok(text.includes(`links in 1\n- rel=cross repo=test-hero quid=${SOURCE} path=self/${SOURCE}.md name=source-map gist: Links local and reached records`));

	const links = textOf(local!);
	assert.ok(links.includes(`links out 2\n- rel=cross repo=alpha quid=${EQUIPMENT} path=kb/${EQUIPMENT}.md name=repair-kit`));
	assert.ok(links.includes(`\n- rel=supports repo=test-hero quid=${LOCAL} path=self/${LOCAL}.md name=local-record`));

	assert.equal(bare!.result.isError, true);
	assert.equal(textOf(bare!), `quid ${SHARED} is in 2 repos; call again with repo set to one of: alpha, beta`);
	assert.equal(named!.result.isError, false);
	assert.ok(textOf(named!).startsWith(`doc repo=beta quid=${SHARED} path=kb/${SHARED}.md\nkind=memo name=shared-beta`));
	assert.equal(wrong!.result.isError, true);
	assert.match(textOf(wrong!), /repo beta does not hold .*; repos that do: alpha/);
	assert.equal(missing!.result.isError, true);
	assert.match(textOf(missing!), /no doc has quid .*katy_search/);

	const bigText = textOf(big!);
	assert.ok(bigText.includes(`[body cut at ${MAX_BODY_CHARS} of `), "a long body says it was cut");
	assert.ok(bigText.includes(`cite path=kb/${BIG}.md`));
	assert.ok(!bigText.includes("x".repeat(MAX_BODY_CHARS)), "the body is capped");
});

test("bad calls are tool results or protocol errors the caller can act on", async (t) => {
	const ctx = fixture(t);
	const replies = await exchange(ctx, [
		call(1, "search", {}),
		call(2, "search", { query: "   " }),
		call(3, "search", { query: "x", limit: 2.5 }),
		call(4, "search", { query: "x", exclude: "nope" }),
		call(5, "read", {}),
		call(6, "status", { verbose: true }),
		call(7, "read", "not an object"),
		call(8, "nothing", {}),
		request(9, "tools/call", {}),
		call(10, "status"),
	]);
	const messages = [
		"query is required",
		"query must be a non-empty string",
		"limit must be a whole number",
		"exclude must be a list of quid strings",
		"quid is required",
		"unknown input verbose; allowed: none",
		"arguments must be an object",
	];
	messages.forEach((message, index) => {
		assert.equal(replies[index]!.result.isError, true, message);
		assert.equal(textOf(replies[index]!), message);
	});
	assert.equal(replies[7]!.error?.code, -32602);
	assert.match(replies[7]!.error!.message, /unknown tool nothing; tools: status, search, read, actions, run/);
	assert.equal(replies[8]!.error?.code, -32602);
	assert.equal(replies[9]!.result.isError, false, "the server still works after errors");
});

test("nothing but JSON lines reaches stdout", async (t) => {
	const ctx = fixture(t);
	const written: string[] = [];
	const writes = process.stdout.write;
	process.stdout.write = ((chunk: unknown) => { written.push(String(chunk)); return true; }) as typeof process.stdout.write;
	t.after(() => { process.stdout.write = writes; });
	await exchange(ctx, [request(1, "initialize", {}), call(2, "status"), call(3, "search", { query: "lanterns" }), call(4, "read", { quid: LOCAL })]);
	process.stdout.write = writes;
	assert.deepEqual(written, [], "the tools print nothing themselves");
	assert.equal(ctx.lines.length, 4);
	for (const line of ctx.lines) assert.doesNotThrow(() => JSON.parse(line));
});

const TOOLBOX_CITE = `cape=toolbox quid=${HAMMER}`;

test("the actions tool lists crud and the gates its kinds link for the hero, and never the work loop", async (t) => {
	const ctx = fixture(t, true);
	ctx.capes = [coreCape];
	const [reply] = await exchange(ctx, [call(1, "actions")]);
	assert.equal(reply!.result.isError, false);
	const lines = textOf(reply!).split("\n");
	assert.match(lines[0]!, /^repo test-hero: \d+ runnable actions; run only a usage listed here$/);
	assert.match(lines[1]!, /^- crud: Reads, mints and edits kb docs \(cape=\S+ quid=01a13354-7dea-7604-b903-b94a5aca2b83\)$/);
	assert.ok(lines.includes("  crud <quid> --gist <gist>"), "crud's usages are listed as a person types them");
	assert.ok(lines.includes("  pass --test <cape>"), "a gate a core kind links is listed");
	assert.ok(lines.some((line) => /^- cape-tests-pass: .* \(cape=\S+ quid=01a138b2-b8f3-7d32-82d2-274fae0f5007\)$/.test(line)));
	for (const gone of ["jump", "land", "pack", "bail", "seed", "dock", "helm", "mint", "katy", "pass", "next", "hammer"]) {
		assert.ok(!lines.some((line) => line.startsWith(`- ${gone}:`)), `${gone} is not listed`);
	}
	assert.ok(!lines.some((line) => /^ {2}(jump|land|pack|bail|seed|dock|mint|katy)\b/.test(line)));
	assert.ok(!lines.some((line) => line.includes("pass --turn")), "gates no kind links are left out");
});

test("a repo lists the documented actions of the capes it wears, and not the work cape's or an undocumented one", async (t) => {
	const ctx = fixture(t, true);
	ctx.capes = [coreCape];
	const report = await katyActions(ctx, { repo: "alpha" });
	assert.deepEqual(report.notListed, []);
	assert.deepEqual(report.actions.filter((action) => action.kind === "cape"), [
		{ name: "hammer", gist: "Drives a nail", kind: "cape", cape: "toolbox", quid: HAMMER, usages: [{ text: "hammer <nail>" }, { text: "hammer --all" }] },
	]);
	const [all] = await exchange(ctx, [call(1, "actions", { repo: "alpha" })]);
	const lines = textOf(all!).split("\n");
	assert.ok(lines.includes(`- hammer: Drives a nail (${TOOLBOX_CITE})`));
	assert.deepEqual(lines.slice(lines.indexOf(`- hammer: Drives a nail (${TOOLBOX_CITE})`) + 1), ["  hammer <nail>", "  hammer --all"]);
	const text = textOf(all!);
	assert.ok(!/- idle:/.test(text), "an action whose doc documents no usage is left out");
	assert.ok(!/- jump:/.test(text) && !text.includes("jump <thing>"), "a work-loop name is left out of any cape");
	assert.ok(!/- chisel:/.test(text), "nothing from the work cape is listed");

	const [hero] = await exchange(ctx, [call(1, "actions")]);
	assert.ok(!textOf(hero!).includes("hammer"), "the hero wears no cape, so it has no cape actions");
});

test("action narrows the listing to one action, with each usage's summary", async (t) => {
	const ctx = fixture(t, true);
	ctx.capes = [coreCape];
	const [one, crud, gate] = await exchange(ctx, [
		call(1, "actions", { repo: "alpha", action: "hammer" }),
		call(2, "actions", { action: "crud" }),
		call(3, "actions", { action: "cape-tests-pass" }),
	]);
	assert.equal(textOf(one!), `repo alpha: 1 runnable action; run only a usage listed here\n- hammer: Drives a nail (${TOOLBOX_CITE})\n  hammer <nail>\n  hammer --all`);
	const crudLines = textOf(crud!).split("\n");
	assert.equal(crudLines.filter((line) => line.startsWith("- ")).length, 1);
	assert.ok(crudLines.some((line) => /^ {4}\S/.test(line)), "the full block gives each usage a description");
	assert.ok(textOf(gate!).includes("  gate of kinds: "), "a gate names the kinds that link it");
});

test("an unknown repo or action is an error result that lists the valid names", async (t) => {
	const ctx = fixture(t, true);
	ctx.capes = [coreCape];
	const [repo, unreached, action] = await exchange(ctx, [
		call(1, "actions", { repo: "nowhere" }),
		call(2, "actions", { repo: "toolbox" }),
		call(3, "actions", { repo: "alpha", action: "jump" }),
	]);
	assert.equal(repo!.result.isError, true);
	assert.equal(textOf(repo!), "repo nowhere is unknown; repos: test-hero, alpha, beta");
	assert.equal(unreached!.result.isError, true);
	assert.match(textOf(unreached!), /^repo toolbox is not reached \(.*cape.*\); repos: test-hero, alpha, beta$/);
	assert.equal(action!.result.isError, true);
	assert.match(textOf(action!), /^repo alpha has no listed action jump; actions: crud, .*hammer$/);
});

test("katyRunnable says yes to a listed usage and no to anything else", async (t) => {
	const ctx = fixture(t, true);
	ctx.capes = [coreCape];
	const runnable = (action: string, usage: string, repo?: string) => katyRunnable(ctx, { repo, action, usage });
	assert.equal(await runnable("crud", "crud <quid> --gist <gist>"), true);
	assert.equal(await runnable("crud", "crud  <quid>   --gist <gist>"), true, "spacing does not matter");
	assert.equal(await runnable("cape-tests-pass", "pass --test <cape>"), true);
	assert.equal(await runnable("hammer", "hammer --all", "alpha"), true);
	assert.equal(await runnable("hammer", "hammer --all"), false, "the hero wears no toolbox");
	assert.equal(await runnable("hammer", "hammer --everything", "alpha"), false, "an undocumented usage");
	assert.equal(await runnable("crud", "crud --gist <gist>"), false);
	assert.equal(await runnable("idle", "idle", "alpha"), false, "no documented usage");
	assert.equal(await runnable("jump", "jump <thing>", "alpha"), false, "a work-loop action");
	assert.equal(await runnable("chisel", "chisel <stone>", "alpha"), false, "an action of the work cape");
	assert.equal(await runnable("land", "land"), false);
	assert.equal(await runnable("crud", "crud <quid>", "nowhere"), false, "an unknown repo");
});

test("the never-listed rule names the work loop, hero setup and katy, and only crud of core", () => {
	for (const action of ["jump", "land", "pack", "bail", "seed", "dock", "helm", "mint", "katy"]) {
		assert.equal(mayList({ name: "toolbox" }, action, false, false), false, action);
		assert.equal(mayList({ name: "toolbox" }, action, false, true), false, `${action} as a gate`);
	}
	for (const cape of [{ name: "nosedive-work" }, { name: "x", shortName: "work" }, { name: "nosedive-katy" }, { name: "nosedive-helm" }]) {
		assert.equal(mayList(cape, "anything", false, false), false, cape.name);
	}
	assert.equal(mayList({ name: "nosedive-core" }, "crud", true, false), true);
	assert.equal(mayList({ name: "nosedive-core" }, "next", true, false), false, "core's other actions are left out");
	assert.equal(mayList({ name: "nosedive-core" }, "cape-tests-pass", true, true), true, "core's gates are listed");
	assert.equal(mayList({ name: "toolbox" }, "hammer", false, false), true);
});

test("the run tool is refused outright when KATY_USER is not in its environment, as in a guest's instance", async () => {
	const run = TOOLS.find((tool) => tool.name === "run")!;
	const ctx = { cwd: tmpdir(), capes: [], out: () => undefined, err: () => undefined, stdin: async () => "" } as Ctx;
	await assert.rejects(run.run(ctx, { command: "crud abc --gist x" }, {}), (error: Error) => error.message === RUN_NEEDS_SIGN_IN && /sign in/.test(error.message));
	await assert.rejects(run.run(ctx, { command: "crud abc --gist x" }, { KATY_USER: "" }), /sign in/, "an empty one is none");
	// With a user the refusal is gone: the tool goes on to its own checks, here the first, which needs no hero.
	await assert.rejects(run.run(ctx, { command: "crud x && jump y" }, { KATY_USER: "01a1dfe3-0000-7000-8000-000000000002" }), /shell syntax/);
	// Over the protocol, where the environment is the process's own.
	const saved = process.env.KATY_USER;
	delete process.env.KATY_USER;
	try {
		const reply = (await handleLine(ctx, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "run", arguments: { command: "crud abc --gist x" } } }))) as { result: { isError: boolean; content: { text: string }[] } };
		assert.equal(reply.result.isError, true);
		assert.equal(reply.result.content[0]!.text, RUN_NEEDS_SIGN_IN);
	} finally {
		if (saved !== undefined) process.env.KATY_USER = saved;
	}
});
