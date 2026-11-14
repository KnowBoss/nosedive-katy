import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Ctx } from "nosedive-core";
import { MAX_BODY_CHARS, MAX_SEARCH_LIMIT, serveMcp, TOOLS } from "./ifa21dbf1b6885f5aa647d78de6e60b0e.ts";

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

function rootDoc(id: string, kind: string, name: string): string {
	return `---\nkind: ${kind}\nid: ${id}\nname: ${name}\ngist: ${JSON.stringify(`${name} root`)}\nscopes:\n  - ${CORE}:\n      canonical: true\n---\n\n# ${name}\n`;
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
function fixture(t: TestContext): Fixture {
	const temp = mkdtempSync(join(tmpdir(), "katy-mcp-"));
	t.after(() => rmSync(temp, { recursive: true, force: true }));
	const previousUser = process.env.NOSEDIVE_USER_DIR;
	process.env.NOSEDIVE_USER_DIR = join(temp, "user");
	t.after(() => {
		if (previousUser === undefined) delete process.env.NOSEDIVE_USER_DIR;
		else process.env.NOSEDIVE_USER_DIR = previousUser;
	});

	const alpha = bareOrigin(temp, "alpha", seededFiles(ALPHA_ROOT, {
		[`kb/${ALPHA_ROOT}.md`]: rootDoc(ALPHA_ROOT, "hero", "alpha-home"),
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
	assert.deepEqual(tools.map((tool) => tool.name), ["katy_status", "katy_search", "katy_read"]);
	assert.deepEqual(tools.map((tool) => tool.name), TOOLS.map((tool) => tool.name));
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
});

test("katy_status names reached repos with counts, unreached repos with why, and the refresh time", async (t) => {
	const ctx = fixture(t);
	const [reply] = await exchange(ctx, [call(1, "katy_status")]);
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

test("katy_search ranks docs, cites each one the same way, and honors repo, exclude and limit", async (t) => {
	const ctx = fixture(t);
	const [plain, scoped, excluded, limited, none] = await exchange(ctx, [
		call(1, "katy_search", { query: "repair kits" }),
		call(2, "katy_search", { query: "lanterns", repo: "beta" }),
		call(3, "katy_search", { query: "lanterns", exclude: [SHARED] }),
		call(4, "katy_search", { query: "lanterns", limit: 1 }),
		call(5, "katy_search", { query: "zebra" }),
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

test("katy_read returns the doc as written with its links, and asks for a repo when a quid is in two", async (t) => {
	const ctx = fixture(t);
	const [read, local, bare, named, wrong, missing, big] = await exchange(ctx, [
		call(1, "katy_read", { quid: EQUIPMENT }),
		call(2, "katy_read", { quid: SOURCE }),
		call(3, "katy_read", { quid: SHARED }),
		call(4, "katy_read", { quid: SHARED, repo: "beta" }),
		call(5, "katy_read", { quid: MANUAL, repo: "beta" }),
		call(6, "katy_read", { quid: "01a1dc31-0000-7000-8000-000000000000" }),
		call(7, "katy_read", { quid: BIG }),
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
		call(1, "katy_search", {}),
		call(2, "katy_search", { query: "   " }),
		call(3, "katy_search", { query: "x", limit: 2.5 }),
		call(4, "katy_search", { query: "x", exclude: "nope" }),
		call(5, "katy_read", {}),
		call(6, "katy_status", { verbose: true }),
		call(7, "katy_read", "not an object"),
		call(8, "katy_run", {}),
		request(9, "tools/call", {}),
		call(10, "katy_status"),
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
	assert.match(replies[7]!.error!.message, /unknown tool katy_run; tools: katy_status, katy_search, katy_read/);
	assert.equal(replies[8]!.error?.code, -32602);
	assert.equal(replies[9]!.result.isError, false, "the server still works after errors");
});

test("nothing but JSON lines reaches stdout", async (t) => {
	const ctx = fixture(t);
	const written: string[] = [];
	const writes = process.stdout.write;
	process.stdout.write = ((chunk: unknown) => { written.push(String(chunk)); return true; }) as typeof process.stdout.write;
	t.after(() => { process.stdout.write = writes; });
	await exchange(ctx, [request(1, "initialize", {}), call(2, "katy_status"), call(3, "katy_search", { query: "lanterns" }), call(4, "katy_read", { quid: LOCAL })]);
	process.stdout.write = writes;
	assert.deepEqual(written, [], "the tools print nothing themselves");
	assert.equal(ctx.lines.length, 4);
	for (const line of ctx.lines) assert.doesNotThrow(() => JSON.parse(line));
});
