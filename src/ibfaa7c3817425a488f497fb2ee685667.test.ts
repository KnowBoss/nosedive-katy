import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import type { Ctx } from "nosedive-core";
import { i01a1336a958f71c7beec4db3195c7966 as launch, i01a135419cdf7f3ba72a31c4092c5bb5 as loadSourceCape } from "nosedive-core";
import { opencodeDir } from "./ia1126bbfe605526e9ea7455c4cef546b.ts";
import { issueCode } from "./iab0c6affda0159e09418d7c49bbebd4d.ts";
import { buildIndex, indexPath, searchIndex } from "./i8e9b8ed7bb20515aad7cbbe70544e1a7.ts";
import { findReachedRepos } from "./id6650520aeb8502795ba88127efcdab1.ts";
import {
	checkModel,
	checkOpenCode,
	DEFAULT_INTERVAL_SECONDS,
	DEFAULT_PORT,
	findExecutable,
	guardTree,
	loggedCycle,
	openCodeEnvironment,
	PINNED_OPENCODE,
	runCycle,
	serve,
	serveOptionsFromArgs,
	shimTarget,
	startCycles,
} from "./ibfaa7c3817425a488f497fb2ee685667.ts";

const CAPE = resolve(import.meta.dirname, "..");
const CAPE_ID = "01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1";
const CORE = "01a1336b-c0b8-7cde-b7c6-285196062297";
const HERO = "01a1dce7-dce8-77a7-ab17-74661a9123d0";
const ALPHA_ROOT = "01a1dce7-dce9-77fb-9022-411e1c219f12";
const ALPHA = "01a1dce7-dcea-7902-941b-8f2e5b7cc9d2";
const ALPHA_DOC = "01a1dce7-dceb-7c15-9910-7b95ea07b734";
const HERO_DOC = "01a1dce7-dcec-7d84-9b5d-df245f46eaf8";
const BETA_ROOT = "01a1dce7-dced-724f-8a94-7414c16e3c2f";
const BETA = "01a1dce7-dcee-7314-96be-65ac35553cca";
const BETA_DOC = "01a1dce7-dcef-7a63-b283-53c8ee7a034c";
const PUSHED_DOC = "01a1dce7-dcf0-7ed3-9c28-e42fe286c97e";
const NEW_HERO_DOC = "01a1dce7-dcf1-7031-a24e-817342e7e507";
const SECOND_PUSHED_DOC = "01a1dcef-0b45-7d18-a14e-ea7416263e77";
const LATER_HERO_DOC = "01a1dce7-dcf2-742f-87b4-41fb061c7bf1";

const dots = (text: string) => text.replaceAll(".", "\\.");

function git(args: string[], cwd: string): string {
	const result = spawnSync("git", args, { cwd, encoding: "utf8" });
	if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${(result.stderr || result.stdout).trim()}`);
	return result.stdout.trim();
}

const commit = (cwd: string, message: string) => git(["-c", "user.name=Katy Test", "-c", "user.email=katy@example.test", "commit", "-q", "-m", message], cwd);

function gitRepo(dir: string, files: Record<string, string>): string {
	mkdirSync(dir, { recursive: true });
	git(["init", "-q", "-b", "main"], dir);
	for (const [file, contents] of Object.entries(files)) {
		const path = join(dir, file);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, contents);
	}
	git(["add", "-A"], dir);
	commit(dir, "fixture");
	return dir;
}

function doc(id: string, kind: string, name: string, gist: string, body: string): string {
	return `---\nkind: ${kind}\nid: ${id}\nname: ${name}\ngist: ${JSON.stringify(gist)}\n---\n\n# ${name}\n\n${body}\n`;
}

function rootDoc(id: string, kind: string, name: string): string {
	return `---\nkind: ${kind}\nid: ${id}\nname: ${name}\ngist: ${JSON.stringify(`${name} root`)}\nscopes:\n  - ${CORE}:\n      canonical: true\n---\n\n# ${name}\n`;
}

function repoDoc(id: string, name: string, origin: string): string {
	return `---\nkind: repo\nid: ${id}\nname: ${name}\ngist: ${JSON.stringify(`${name} test repo`)}\nmeta:\n  trunk: main\n  remotes:\n    origin: ${JSON.stringify(origin)}\n---\n\n# ${name}\n`;
}

function seededRepo(temp: string, name: string, root: string, docs: Record<string, string>): { work: string; origin: string } {
	const work = gitRepo(join(temp, `${name}-work`), {
		".nosedive/config.yaml": `id: ${root}\nworkspace: ./workspace\nroots:\n  - kb/${root}.md\n`,
		".nosedive/kinds/.keep": "",
		".nosedive/repos/.keep": "",
		[`kb/${root}.md`]: rootDoc(root, "hero", `${name}-home`),
		...docs,
	});
	const origin = join(temp, `${name}.git`);
	git(["clone", "-q", "--bare", work, origin], temp);
	return { work, origin };
}

type Fixture = {
	ctx: Ctx;
	temp: string;
	hero: string;
	alpha: { work: string; origin: string };
	lines: string[];
	errs: string[];
};

/** A hero with a user directory of its own and one reached seeded repo, alpha, docked from a local bare origin. */
function fixture(t: TestContext): Fixture {
	const temp = mkdtempSync(join(tmpdir(), "katy-serve-"));
	t.after(() => rmSync(temp, { recursive: true, force: true }));
	const previousUser = process.env.NOSEDIVE_USER_DIR;
	process.env.NOSEDIVE_USER_DIR = join(temp, "user");
	t.after(() => {
		if (previousUser === undefined) delete process.env.NOSEDIVE_USER_DIR;
		else process.env.NOSEDIVE_USER_DIR = previousUser;
	});
	const alpha = seededRepo(temp, "alpha", ALPHA_ROOT, { [`kb/${ALPHA_DOC}.md`]: doc(ALPHA_DOC, "memo", "alpha-note", "A note in alpha", "Alpha keeps a tangerine ledger.") });
	const hero = gitRepo(join(temp, "hero"), {
		".nosedive/config.yaml": `id: ${HERO}\nworkspace: ./workspace\nroots:\n  - self/${HERO}.md\n`,
		".nosedive/kinds/.keep": "",
		[`.nosedive/repos/${ALPHA}.md`]: repoDoc(ALPHA, "alpha", alpha.origin),
		[`self/${HERO}.md`]: rootDoc(HERO, "hero", "serve-hero"),
		[`self/${HERO_DOC}.md`]: doc(HERO_DOC, "memo", "hero-note", "A note in the hero", "The hero keeps a quince list."),
	});
	const lines: string[] = [];
	const errs: string[] = [];
	return { ctx: { cwd: hero, out: (text) => lines.push(text), err: (text) => errs.push(text), stdin: async () => "", capes: [] }, temp, hero, alpha, lines, errs };
}

function publishAlpha(f: Fixture, message: string): void {
	git(["add", "-A"], f.alpha.work);
	commit(f.alpha.work, message);
	git(["push", "-q", f.alpha.origin, "HEAD:main"], f.alpha.work);
}

function pushToAlpha(f: Fixture, id: string, name: string, body: string): void {
	writeFileSync(join(f.alpha.work, "kb", `${id}.md`), doc(id, "memo", name, `${name} gist`, body));
	publishAlpha(f, name);
}

const quids = async (f: Fixture, words: string) => (await searchIndex(f.ctx, words, { refresh: false })).map((result) => result.quid);

async function until(condition: () => boolean | Promise<boolean>, what: string, ms = 30000): Promise<void> {
	const deadline = Date.now() + ms;
	while (Date.now() < deadline) {
		if (await condition()) return;
		await sleep(100);
	}
	assert.fail(`timed out waiting for ${what}`);
}

const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	const { port } = server.address() as { port: number };
	await new Promise<void>((done) => server.close(() => done()));
	return port;
}

/** A model server answering `GET /v1/models` as OpenAI-compatible ones do; no answer from the handler is no reply at all. */
async function modelServer(t: TestContext, handler: (path: string) => { status: number; body: string } | undefined): Promise<string> {
	const server: Server = createServer((request, response) => {
		const answer = handler(request.url ?? "");
		if (!answer) return;
		response.writeHead(answer.status, { "content-type": "application/json" });
		response.end(answer.body);
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	t.after(() => {
		server.closeAllConnections();
		server.close();
	});
	return `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
}

const models = (...ids: string[]) => ({ status: 200, body: JSON.stringify({ object: "list", data: ids.map((id) => ({ id, object: "model" })) }) });

/** An `opencode` program in a directory put first on PATH: it answers `--version`, and otherwise records how it was started, starts a child of its own, and serves HTTP on the port it was given. */
function fakeOpenCode(t: TestContext, temp: string): { dir: string; log: string } {
	const dir = join(temp, "bin");
	mkdirSync(dir, { recursive: true });
	const log = join(temp, "opencode-started.json");
	writeFileSync(join(dir, "fake.mjs"), `
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { appendFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "--version") {
	console.log(process.env.FAKE_VERSION ?? "${PINNED_OPENCODE}");
	process.exit(0);
}
const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(OPENCODE_|XDG_|PWD$|KATY_USER$)/.test(name)));
const started = JSON.stringify({ args, cwd: process.cwd(), pid: process.pid, grandchild: grandchild.pid, env });
writeFileSync(process.env.FAKE_LOG, started);
appendFileSync(process.env.FAKE_LOG + ".all", started + "\\n");
if (process.env.FAKE_EXIT) process.exit(Number(process.env.FAKE_EXIT));
const host = args[args.indexOf("--hostname") + 1];
const server = createServer((request, response) => response.end(request.url === "/who" ? JSON.stringify({ pid: process.pid, user: process.env.KATY_USER ?? null }) : "ok"));
server.listen(Number(args[args.indexOf("--port") + 1]), host, () => console.log("opencode server listening on http://" + host + ":" + server.address().port));
`);
	if (process.platform === "win32") {
		writeFileSync(join(dir, "opencode.cmd"), `@echo off\r\n"${process.execPath}" "%~dp0fake.mjs" %*\r\n`);
	} else {
		writeFileSync(join(dir, "opencode"), `#!/bin/sh\nexec "${process.execPath}" "${join(dir, "fake.mjs")}" "$@"\n`);
		chmodSync(join(dir, "opencode"), 0o755);
	}
	const names = ["PATH", "FAKE_LOG", "FAKE_VERSION", "FAKE_EXIT", "OPENCODE_CONFIG_CONTENT"];
	const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
	process.env.PATH = `${dir}${delimiter}${previous.PATH ?? ""}`;
	process.env.FAKE_LOG = log;
	delete process.env.FAKE_VERSION;
	delete process.env.FAKE_EXIT;
	process.env.OPENCODE_CONFIG_CONTENT = "{}";
	t.after(() => {
		for (const [name, value] of Object.entries(previous)) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
	});
	return { dir, log };
}

type Started = { args: string[]; cwd: string; pid: number; grandchild: number; env: Record<string, string> };

test("the model check passes on a listed model and says what failed, and what to do, otherwise", async (t) => {
	const listed = await modelServer(t, (path) => (path === "/v1/models" ? models("other:1b", "nosedive-qwen:4b") : { status: 404, body: "no" }));
	await checkModel({ endpoint: listed, model: "nosedive-qwen:4b" });
	await checkModel({ endpoint: `${listed}/`, model: "other:1b" });

	const port = await freePort();
	await assert.rejects(
		checkModel({ endpoint: `http://127.0.0.1:${port}/v1`, model: "nosedive-qwen:4b" }),
		(error: Error) => error.message.includes(`GET http://127.0.0.1:${port}/v1/models failed`) && /ECONNREFUSED/.test(error.message) && error.message.includes("ollama serve") && error.message.includes("--endpoint"),
	);

	const notFound = await modelServer(t, () => ({ status: 404, body: "not here" }));
	await assert.rejects(checkModel({ endpoint: notFound, model: "m" }), new RegExp(`GET ${notFound}/models answered 404, not 200.*base URL, which ends in /v1`));

	const missing = await modelServer(t, () => models("qwen3.5:4b", "llama:8b"));
	await assert.rejects(checkModel({ endpoint: missing, model: "nosedive-qwen:4b" }), (error: Error) =>
		error.message.includes('no model "nosedive-qwen:4b"') && error.message.includes("it lists: qwen3.5:4b, llama:8b")
		&& error.message.includes("ollama create nosedive-qwen:4b -f Modelfile") && error.message.includes("ollama pull nosedive-qwen:4b"));
	const empty = await modelServer(t, () => models());
	await assert.rejects(checkModel({ endpoint: empty, model: "m" }), /it lists: nothing/);

	const notAList = await modelServer(t, () => ({ status: 200, body: "<html>" }));
	await assert.rejects(checkModel({ endpoint: notAList, model: "m" }), /not with an OpenAI-style model list/);
	const wrongShape = await modelServer(t, () => ({ status: 200, body: JSON.stringify({ models: [] }) }));
	await assert.rejects(checkModel({ endpoint: wrongShape, model: "m" }), /not with an OpenAI-style model list/);

	const silent = await modelServer(t, () => undefined);
	await assert.rejects(checkModel({ endpoint: silent, model: "m" }, 200), /does not answer.*timeout/i);
});

test("the OpenCode check finds the program on the path, and refuses another version unless allowed", (t) => {
	const temp = mkdtempSync(join(tmpdir(), "katy-opencode-"));
	t.after(() => rmSync(temp, { recursive: true, force: true }));
	const fake = fakeOpenCode(t, temp);
	const program = findExecutable("opencode", fake.dir);
	assert.ok(program?.startsWith(fake.dir));
	assert.equal(findExecutable("opencode", join(temp, "nowhere")), undefined);
	assert.equal(findExecutable("opencode", `${join(temp, "nowhere")}${delimiter}${fake.dir}`), program, "the path is searched in order");
	assert.equal(checkOpenCode(fake.dir, false), program);

	process.env.FAKE_VERSION = "1.2.3";
	assert.throws(() => checkOpenCode(fake.dir, false), (error: Error) => error.message.includes("OpenCode 1.2.3") && error.message.includes(`written for ${PINNED_OPENCODE}`) && error.message.includes("--allow-opencode-version"));
	assert.equal(checkOpenCode(fake.dir, true), program, "the option allows it");
	assert.throws(() => checkOpenCode(join(temp, "nowhere"), true), new RegExp(`opencode is not on PATH.*${dots(PINNED_OPENCODE)}`));
	assert.ok(!existsSync(fake.log), "only `--version` was run");
});

test("an npm shim is resolved to the program it runs, and anything else is left to the command interpreter", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "katy-shim-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const target = join(dir, "node_modules", "opencode-ai", "bin", "opencode.exe");
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(target, "");
	const shim = join(dir, "opencode.cmd");
	writeFileSync(shim, "@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\"%dp0%\\node_modules\\opencode-ai\\bin\\opencode.exe\"   %*\r\n");
	assert.equal(shimTarget(shim), target);
	writeFileSync(shim, "@echo off\r\nnode \"%~dp0fake.mjs\" %*\r\n");
	assert.equal(shimTarget(shim), undefined, "a shim that is not npm's");
	writeFileSync(shim, "\"%dp0%\\node_modules\\gone\\bin\\opencode.exe\" %*\r\n");
	assert.equal(shimTarget(shim), undefined, "a target that is not there");
});

test("OpenCode's environment is the caller's without its own OPENCODE_ variables, then katy's, with PWD at its directory", () => {
	const base = { PATH: "/bin", HOME: "/home/x", OPENCODE_CONFIG_CONTENT: "{}", opencode_permission: "{}", XDG_CONFIG_HOME: "/home/x/.config", PWD: "/somewhere" };
	const env = openCodeEnvironment("/user/katy/h/opencode", "/user/katy/h/opencode/cwd", base);
	assert.equal(env.PATH, "/bin");
	assert.equal(env.HOME, "/home/x");
	assert.equal(env.PWD, "/user/katy/h/opencode/cwd");
	assert.equal(env.XDG_CONFIG_HOME, join("/user/katy/h/opencode", "xdg", "config"), "katy's value wins");
	assert.equal(env.OPENCODE_PURE, "1");
	assert.equal(env.OPENCODE_CONFIG, join("/user/katy/h/opencode", "opencode.json"));
	assert.ok(!("OPENCODE_CONFIG_CONTENT" in env) && !("opencode_permission" in env), "the caller's own OPENCODE_ variables are gone");
});

test("options default to a stable address and a minute, and refuse what cannot be one", () => {
	const options = serveOptionsFromArgs({});
	assert.deepEqual({ ...options, settings: undefined }, { settings: undefined, hostname: "127.0.0.1", port: DEFAULT_PORT, intervalSeconds: DEFAULT_INTERVAL_SECONDS, allowOpencodeVersion: false });
	assert.ok(DEFAULT_PORT > 0 && DEFAULT_INTERVAL_SECONDS === 60);
	const given = serveOptionsFromArgs({ hostname: "0.0.0.0", port: "8080", interval: "5", allowOpencodeVersion: true, model: "m:1b", allowRemoteEndpoint: true });
	assert.deepEqual(given, { settings: { model: "m:1b", allowRemoteEndpoint: true }, hostname: "0.0.0.0", port: 8080, intervalSeconds: 5, allowOpencodeVersion: true });
	assert.throws(() => serveOptionsFromArgs({ port: "0" }), /--port takes a whole number between 1 and 65535/);
	assert.throws(() => serveOptionsFromArgs({ port: "70000" }), /--port/);
	assert.throws(() => serveOptionsFromArgs({ port: "http" }), /--port takes a whole number/);
	assert.throws(() => serveOptionsFromArgs({ interval: "0" }), /--interval takes a whole number of seconds, at least 1/);
	assert.throws(() => serveOptionsFromArgs({ context: "lots" }), /--context takes a whole number of tokens/);
});

test("a cycle picks up a commit pushed to a reached repo and a repo doc added to the hero, and a failed cycle leaves the index usable", async (t) => {
	const f = fixture(t);
	await buildIndex(f.ctx, await findReachedRepos(f.ctx));
	assert.deepEqual(await quids(f, "tangerine"), [ALPHA_DOC]);

	const timed = async (what: string, run: () => ReturnType<typeof runCycle>) => {
		const began = performance.now();
		const report = await run();
		t.diagnostic(`cycle, ${what}: ${Math.round(performance.now() - began)}ms`);
		return report;
	};
	const quiet = await timed("nothing changed", () => runCycle(f.ctx));
	assert.equal(quiet.rebuilt, false, "nothing changed, so a refresh, not a rebuild");
	assert.deepEqual({ ...quiet.refresh, unchanged: undefined }, { added: 0, changed: 0, removed: 0, unchanged: undefined });
	assert.deepEqual([quiet.kept, quiet.warnings], [[], []]);

	pushToAlpha(f, PUSHED_DOC, "pushed-note", "A commit pushed to the origin brings a persimmon.");
	assert.deepEqual(await quids(f, "persimmon"), [], "not indexed before the cycle");
	const pushed = await timed("a commit pushed", () => runCycle(f.ctx));
	assert.equal(pushed.rebuilt, false, "a new doc in a reached repo is a refresh");
	assert.equal(pushed.refresh?.added, 1);
	assert.deepEqual(await quids(f, "persimmon"), [PUSHED_DOC]);

	const beta = seededRepo(f.temp, "beta", BETA_ROOT, { [`kb/${BETA_DOC}.md`]: doc(BETA_DOC, "memo", "beta-note", "A note in beta", "Beta keeps a kumquat shelf.") });
	writeFileSync(join(f.hero, ".nosedive", "repos", `${BETA}.md`), repoDoc(BETA, "beta", beta.origin));
	const added = await timed("a repo added, so a rebuild", () => runCycle(f.ctx));
	assert.equal(added.rebuilt, true, "a new repo doc changes the repos reached, which only a build sees");
	assert.deepEqual(await quids(f, "kumquat"), [BETA_DOC]);
	assert.deepEqual(await quids(f, "persimmon"), [PUSHED_DOC]);
	assert.equal((await runCycle(f.ctx)).rebuilt, false, "and the next cycle is a refresh again");

	// A repo whose trunk stops being seeded is not reached this time, and the index keeps what it has of it.
	const config = join(f.alpha.work, ".nosedive", "config.yaml");
	const seeded = readFileSync(config, "utf8");
	rmSync(config);
	publishAlpha(f, "unseed");
	pushToAlpha(f, SECOND_PUSHED_DOC, "second-note", "A second commit brings a loquat.");
	const lost = await runCycle(f.ctx);
	assert.equal(lost.rebuilt, false, "the index is not rebuilt without alpha");
	assert.equal(lost.kept.length, 1);
	assert.match(lost.kept[0]!, /^alpha \(/);
	assert.deepEqual(await quids(f, "tangerine"), [ALPHA_DOC], "alpha's docs are still indexed");
	assert.deepEqual(await quids(f, "loquat"), [], "but the commit is not");
	assert.deepEqual(await quids(f, "kumquat"), [BETA_DOC]);
	await loggedCycle(f.ctx);
	assert.equal(f.errs.length, 1, "one line");
	assert.match(f.errs[0]!, /^katy: refresh incomplete: .*alpha \(.*, so what the index has of it is kept$/);
	writeFileSync(config, seeded);
	publishAlpha(f, "reseed");
	const recovered = await runCycle(f.ctx);
	assert.deepEqual([recovered.kept, recovered.refresh?.added], [[], 1], "reached again once it is seeded");
	assert.deepEqual(await quids(f, "loquat"), [SECOND_PUSHED_DOC]);

	// The origin vanishes: dock goes on with the cache it has, and says so.
	f.errs.length = 0;
	rmSync(f.alpha.origin, { recursive: true, force: true });
	const offline = await runCycle(f.ctx);
	assert.equal(offline.rebuilt, false);
	assert.equal(offline.warnings.length, 1);
	assert.match(offline.warnings[0]!, /^cannot fetch alpha from .*so its cache is used as it is/);
	assert.deepEqual(await quids(f, "loquat"), [SECOND_PUSHED_DOC], "the index is as it was");
	await loggedCycle(f.ctx);
	assert.equal(f.errs.length, 1, "one line");
	assert.match(f.errs[0]!, /^katy: refresh incomplete: cannot fetch alpha from [^\n]+$/);

	// A cycle that throws is one logged line, and the index is as it was.
	f.errs.length = 0;
	await loggedCycle({ ...f.ctx, cwd: f.temp });
	assert.equal(f.errs.length, 1);
	assert.match(f.errs[0]!, /^katy: refresh failed, keeping what the index has: [^\n]+$/);
	assert.deepEqual(await quids(f, "tangerine"), [ALPHA_DOC]);
});

test("cycles never overlap, and stopping waits for the one in progress", async () => {
	let running = 0;
	let most = 0;
	let runs = 0;
	const cycles = startCycles(async () => {
		running++;
		runs++;
		most = Math.max(most, running);
		await sleep(40);
		running--;
	}, 5);
	await sleep(400);
	await cycles.stop();
	assert.equal(running, 0, "stop waited for the cycle in progress");
	const after = runs;
	await sleep(100);
	assert.equal(runs, after, "no cycle starts after stop");
	assert.equal(most, 1);
	assert.ok(runs >= 3, `${runs} cycles`);

	let failures = 0;
	const failing = startCycles(async () => {
		failures++;
		throw new Error("a cycle that throws");
	}, 5);
	await sleep(100);
	await failing.stop();
	assert.ok(failures >= 2, "a throwing cycle does not end the timer");
});

test("the guard ends a child when its parent is killed outright, and not once it is released", async () => {
	const idle = () => spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
		stdio: "ignore",
		detached: process.platform !== "win32",
	});
	const [parent, doomed, kept] = [idle(), idle(), idle()];
	try {
		guardTree(parent.pid!, doomed.pid!);
		guardTree(parent.pid!, kept.pid!).release();
		await sleep(1000);
		assert.ok(alive(doomed.pid!) && alive(kept.pid!), "nothing is ended while the parent lives");
		parent.kill("SIGKILL");
		await until(() => !alive(doomed.pid!), "the guard to end the child", 10000);
		await sleep(1500);
		assert.ok(alive(kept.pid!), "a released child is left alone");
	} finally {
		for (const each of [parent, doomed, kept]) each.kill("SIGKILL");
	}
});

test("a build replaces the index in place, so a reader in another process and a second refresher are never failed or shown a half-built index", async (t) => {
	const f = fixture(t);
	const found = await findReachedRepos(f.ctx);
	await buildIndex(f.ctx, found);
	const script = join(f.temp, "reader.mjs");
	writeFileSync(script, `
const [, , indexModule, hero, seconds] = process.argv;
const { searchIndex, refreshIndex } = await import(indexModule);
const ctx = { cwd: hero, out() {}, err() {}, stdin: async () => "", capes: [] };
let reads = 0;
let empty = 0;
let refreshes = 0;
const errors = [];
const end = Date.now() + Number(seconds) * 1000;
while (Date.now() < end) {
	try {
		if ((await searchIndex(ctx, "tangerine", { refresh: false })).length === 0) empty++;
		reads++;
		if (reads % 4 === 0) {
			await refreshIndex(ctx);
			refreshes++;
		}
	} catch (error) {
		errors.push(String(error.message));
	}
}
console.log(JSON.stringify({ reads, empty, refreshes, errors: errors.slice(0, 3) }));
`);
	const reader = spawn(process.execPath, [...process.execArgv, script, new URL("./i8e9b8ed7bb20515aad7cbbe70544e1a7.ts", import.meta.url).href, f.hero, "4"], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
	let output = "";
	let failure = "";
	reader.stdout.on("data", (chunk) => (output += chunk));
	reader.stderr.on("data", (chunk) => (failure += chunk));
	const done = new Promise<void>((finish) => reader.once("exit", () => finish()));
	let builds = 0;
	while (reader.exitCode === null) {
		await buildIndex(f.ctx, found);
		builds++;
		await sleep(10);
	}
	await done;
	assert.ok(output, failure);
	const result = JSON.parse(output) as { reads: number; empty: number; refreshes: number; errors: string[] };
	assert.deepEqual(result.errors, [], failure);
	assert.equal(result.empty, 0, "a reader never saw an index without the doc");
	assert.ok(result.reads > 20 && result.refreshes > 5 && builds > 5, `${result.reads} reads, ${result.refreshes} refreshes, ${builds} builds`);
	assert.deepEqual(await quids(f, "tangerine"), [ALPHA_DOC]);
});

test("serve checks, builds, starts OpenCode as documented, prints the address once, refreshes on its timer and stops OpenCode with its children", async (t) => {
	const f = fixture(t);
	const endpoint = await modelServer(t, () => models("nosedive-qwen:4b"));
	const fake = fakeOpenCode(t, f.temp);
	const port = await freePort();
	const stop = new AbortController();
	const running = serve(f.ctx, { settings: { endpoint }, hostname: "127.0.0.1", port, intervalSeconds: 1, allowOpencodeVersion: false }, stop.signal);
	running.catch(() => undefined);

	await until(() => f.lines.length > 0, "the address");
	assert.deepEqual(f.lines, [`katy serving OpenCode at http://127.0.0.1:${port}`]);
	const started = JSON.parse(readFileSync(fake.log, "utf8")) as Started;
	assert.deepEqual(started.args, ["serve", "--hostname", "127.0.0.1", "--port", "0"], "the guest listens on loopback, on a port the OS picks");
	const dir = join(opencodeDir(HERO), "guest");
	assert.equal(started.env.OPENCODE_CONFIG, join(dir, "opencode.json"));
	assert.ok(existsSync(started.env.OPENCODE_CONFIG!), "the config is written before OpenCode starts");
	const config = JSON.parse(readFileSync(started.env.OPENCODE_CONFIG!, "utf8")) as { provider: { katy: { options: { baseURL: string } } } };
	assert.equal(config.provider.katy.options.baseURL, endpoint);
	for (const [name, value] of Object.entries({ OPENCODE_PURE: "1", OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_AUTOUPDATE: "1", XDG_CONFIG_HOME: join(dir, "xdg", "config"), XDG_DATA_HOME: join(dir, "xdg", "data") })) {
		assert.equal(started.env[name], value, name);
	}
	assert.ok(!("OPENCODE_CONFIG_CONTENT" in started.env), "the caller's own OPENCODE_ variable did not reach it");
	assert.equal(started.env.PWD, join(dir, "cwd"));
	assert.equal(started.cwd.toLowerCase(), join(dir, "cwd").toLowerCase());
	assert.ok(!existsSync(join(started.cwd, ".git")), "it runs outside any repo");
	assert.ok(alive(started.pid) && alive(started.grandchild));
	assert.ok((await fetch(`http://127.0.0.1:${port}/`)).ok, "it answers at the address");
	assert.deepEqual(await quids(f, "tangerine"), [ALPHA_DOC], "the index was built before it started");

	// The timer picks up a doc added to the hero.
	writeFileSync(join(f.hero, "self", `${NEW_HERO_DOC}.md`), doc(NEW_HERO_DOC, "memo", "late-note", "Added while serving", "A marmalade recipe, added while serve runs."));
	await until(async () => (await quids(f, "marmalade")).length === 1, "the timer to index the new doc");
	assert.equal(f.lines.length, 1, "the address is printed once");
	assert.deepEqual(f.errs.map((line) => line.replace(/\d+$/, "<port>")), ["katy: started OpenCode for guest on 127.0.0.1:<port>"]);
	assert.ok(!("KATY_USER" in started.env), "the guest has no user");

	stop.abort();
	await running;
	assert.ok(!alive(started.pid), "OpenCode is stopped");
	assert.ok(!alive(started.grandchild), "and what it started");
	await assert.rejects(fetch(`http://127.0.0.1:${port}/`), "nothing answers at the address");
	writeFileSync(join(f.hero, "self", `${LATER_HERO_DOC}.md`), doc(LATER_HERO_DOC, "memo", "later-note", "Added after serve stopped", "A zucchini recipe."));
	await sleep(2500);
	assert.deepEqual(await quids(f, "zucchini"), [], "the timer is stopped with serve");
});

test("serve fails, with OpenCode's own words, when OpenCode exits by itself", async (t) => {
	const f = fixture(t);
	const endpoint = await modelServer(t, () => models("nosedive-qwen:4b"));
	const fake = fakeOpenCode(t, f.temp);
	process.env.FAKE_EXIT = "3";
	const port = await freePort();
	await assert.rejects(
		serve(f.ctx, { settings: { endpoint }, hostname: "127.0.0.1", port, intervalSeconds: 60, allowOpencodeVersion: false }, new AbortController().signal),
		/opencode exited with code 3 before it answered/,
	);
	// The fake starts a child that outlives it; it is the test's own, so the test ends it.
	const started = JSON.parse(readFileSync(fake.log, "utf8")) as Started;
	try {
		process.kill(started.grandchild);
	} catch {
		// It had gone already.
	}
	assert.deepEqual(f.lines, [], "no address was printed");
});

test("serve starts nothing when a check fails", async (t) => {
	const f = fixture(t);
	const fake = fakeOpenCode(t, f.temp);
	const options = { hostname: "127.0.0.1", port: await freePort(), intervalSeconds: 60, allowOpencodeVersion: false };
	const signal = new AbortController().signal;
	const nothingStarted = () => {
		assert.ok(!existsSync(fake.log), "opencode was not started");
		assert.ok(!existsSync(indexPath(f.ctx)), "no index was built");
		assert.ok(!existsSync(join(opencodeDir(HERO), "opencode.json")), "no config was written");
		assert.deepEqual(f.lines, []);
	};

	await assert.rejects(serve(f.ctx, { ...options, settings: { endpoint: `http://127.0.0.1:${await freePort()}/v1` } }, signal), /the model server does not answer: GET http:\/\/127\.0\.0\.1:\d+\/v1\/models failed/);
	nothingStarted();
	const another = await modelServer(t, () => models("another:1b"));
	await assert.rejects(serve(f.ctx, { ...options, settings: { endpoint: another } }, signal), /no model "nosedive-qwen:4b"/);
	nothingStarted();
	await assert.rejects(serve(f.ctx, { ...options, settings: { endpoint: "http://example.com/v1" } }, signal), /not loopback or private-network.*--allow-remote-endpoint/);
	nothingStarted();

	const good = await modelServer(t, () => models("nosedive-qwen:4b"));
	process.env.FAKE_VERSION = "9.9.9";
	await assert.rejects(serve(f.ctx, { ...options, settings: { endpoint: good } }, signal), new RegExp(`OpenCode 9\\.9\\.9.*written for ${dots(PINNED_OPENCODE)}`));
	nothingStarted();
});

test("katy serve, as the usage, refuses what cannot be served with its message and a failing exit", async (t) => {
	const f = fixture(t);
	const fake = fakeOpenCode(t, f.temp);
	const cape = await loadSourceCape(CAPE, CAPE_ID, "nosedive-katy");
	const out: string[] = [];
	const err: string[] = [];
	const run = (argv: string[]) => launch(["katy", "serve", ...argv], { ...f.ctx, capes: [cape], out: (line) => out.push(line), err: (line) => err.push(line) });

	const closed = await freePort();
	assert.equal(await run(["--endpoint", `http://127.0.0.1:${closed}/v1`, "--port", String(await freePort())]), 1);
	assert.match(err.join("\n"), new RegExp(`the model server does not answer: GET http://127\\.0\\.0\\.1:${closed}/v1/models failed .*ECONNREFUSED`));
	assert.equal(await run(["--endpoint", "http://example.com/v1"]), 1);
	assert.match(err.join("\n"), /not loopback or private-network.*--allow-remote-endpoint/);
	assert.equal(await run(["--port", "0"]), 1);
	assert.match(err.join("\n"), /--port takes a whole number between 1 and 65535/);
	assert.equal(await run(["--context", "lots"]), 1);
	assert.match(err.join("\n"), /--context takes a whole number of tokens/);
	assert.deepEqual(out, []);
	assert.ok(!existsSync(fake.log), "opencode was never started");
});

const ADA = "01a1dfe4-0000-7000-8000-000000000002";
const adaDoc = `---\nkind: user\nid: ${ADA}\nname: Ada Example\ngist: "Ada uses Katy"\nscopes:\n  - ${CAPE_ID}:\n      canonical: true\nmeta:\n  email: ada@example.com\n---\n\n# Ada Example\n`;

type Answer = { status: number; headers: IncomingHttpHeaders; body: string };

/** One HTTP request to katy, as a browser makes it: its own Host and Origin, and the cookies it was given. */
function ask(port: number, method: string, path: string, options: { cookie?: string; form?: Record<string, string> } = {}): Promise<Answer> {
	return new Promise((resolve, reject) => {
		const body = options.form ? new URLSearchParams(options.form).toString() : undefined;
		const headers: Record<string, string> = { host: `katy.test:${port}`, origin: `http://katy.test:${port}`, "sec-fetch-dest": "document", "sec-fetch-mode": "navigate", "sec-fetch-site": "same-origin", accept: "text/html" };
		if (options.cookie) headers.cookie = options.cookie;
		if (body !== undefined) Object.assign(headers, { "content-type": "application/x-www-form-urlencoded", "content-length": String(Buffer.byteLength(body)) });
		const req = httpRequest({ host: "127.0.0.1", port, method, path, headers }, (res) => {
			let text = "";
			res.on("data", (chunk: Buffer) => (text += chunk));
			res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: text }));
		});
		req.on("error", reject);
		req.end(body);
	});
}

const cookiesOf = (answer: Answer) => (answer.headers["set-cookie"] ?? []).map((cookie) => cookie.split(";")[0]).join("; ");

/** What each fake OpenCode that was started recorded, oldest first. */
const startedAll = (fake: { log: string }) => readFileSync(`${fake.log}.all`, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Started);

/** The fake starts a child that outlives it; those are the test's own, so the test ends them. */
function killGrandchildren(t: TestContext, fake: { log: string }): void {
	t.after(() => {
		if (!existsSync(`${fake.log}.all`)) return;
		for (const { grandchild } of startedAll(fake)) {
			try {
				process.kill(grandchild);
			} catch {
				// It had gone already.
			}
		}
	});
}

test("serve fronts OpenCode: a guest and each signed-in user get their own instance on loopback, in their own directory, and stopping serve stops all", async (t) => {
	const f = fixture(t);
	writeFileSync(join(f.hero, "self", `${ADA}.md`), adaDoc);
	const endpoint = await modelServer(t, () => models("nosedive-qwen:4b"));
	const fake = fakeOpenCode(t, f.temp);
	killGrandchildren(t, fake);
	const port = await freePort();
	const stop = new AbortController();
	const running = serve(f.ctx, { settings: { endpoint }, hostname: "127.0.0.1", port, intervalSeconds: 60, allowOpencodeVersion: false }, stop.signal);
	running.catch(() => undefined);
	await until(() => f.lines.length > 0, "the address");
	assert.deepEqual(f.lines, [`katy serving OpenCode at http://127.0.0.1:${port}`]);

	// A browser with no cookie is a guest.
	const guest = JSON.parse((await ask(port, "GET", "/who")).body) as { pid: number; user: string | null };
	assert.equal(guest.user, null);
	// Ada signs in with a code from `katy code`, and is asked nothing, having just answered.
	const issued = await issueCode(f.ctx, "ada@example.com");
	const signedIn = await ask(port, "POST", "/.katy/sign-in/code", { form: { email: "ada@example.com", code: issued!.code } });
	assert.equal(signedIn.status, 303, signedIn.body);
	const cookie = cookiesOf(signedIn);
	const ada = JSON.parse((await ask(port, "GET", "/who", { cookie })).body) as { pid: number; user: string | null };
	assert.equal(ada.user, ADA, "KATY_USER is the user's quid in the user's instance");
	assert.notEqual(ada.pid, guest.pid);
	const guestAgain = JSON.parse((await ask(port, "GET", "/who")).body) as { pid: number };
	assert.equal(guestAgain.pid, guest.pid, "the guests share one instance");

	const [first, second] = startedAll(fake);
	assert.equal(first!.pid, guest.pid);
	assert.equal(second!.pid, ada.pid);
	const base = opencodeDir(HERO);
	for (const [started, key] of [[first!, "guest"], [second!, ADA]] as const) {
		const dir = join(base, key);
		assert.deepEqual(started.args, ["serve", "--hostname", "127.0.0.1", "--port", "0"], `${key} listens on loopback only, on a port the OS picks`);
		assert.equal(started.env.OPENCODE_CONFIG, join(dir, "opencode.json"), `${key}'s own config`);
		assert.equal(started.env.XDG_DATA_HOME, join(dir, "xdg", "data"), `${key}'s own state and history`);
		assert.equal(started.env.XDG_CONFIG_HOME, join(dir, "xdg", "config"));
		assert.equal(started.cwd.toLowerCase(), join(dir, "cwd").toLowerCase(), `${key}'s own working directory`);
		assert.equal(started.env.PWD, join(dir, "cwd"));
	}
	assert.ok(!("KATY_USER" in first!.env), "the guest has no user");
	assert.equal(second!.env.KATY_USER, ADA);
	type Written = { permission: Record<string, string>; agents: { katy: { system: string } } };
	const guestConfig = JSON.parse(readFileSync(first!.env.OPENCODE_CONFIG!, "utf8")) as Written;
	const adaConfig = JSON.parse(readFileSync(second!.env.OPENCODE_CONFIG!, "utf8")) as Written;
	assert.ok(!("katy_run" in guestConfig.permission), "the guest's config has no run tool");
	assert.equal(adaConfig.permission.katy_run, "ask", "the user's asks");
	assert.notEqual(guestConfig.agents.katy.system, adaConfig.agents.katy.system);

	// Neither answers on the machine's own address, whatever katy listens on.
	const ports = f.errs.map((line) => /on 127\.0\.0\.1:(\d+)$/.exec(line)?.[1]).filter((value): value is string => value !== undefined).map(Number);
	assert.equal(ports.length, 2);
	assert.equal(new Set([...ports, port]).size, 3, "three listeners, three ports");
	const outside = Object.values(networkInterfaces()).flat().filter((entry) => entry && entry.family === "IPv4" && !entry.internal).map((entry) => entry!.address);
	for (const address of outside) {
		for (const instancePort of ports) {
			await assert.rejects(fetch(`http://${address}:${instancePort}/who`, { signal: AbortSignal.timeout(3000) }), `${address}:${instancePort} must not answer`);
		}
	}
	for (const instancePort of ports) assert.equal((await fetch(`http://127.0.0.1:${instancePort}/who`)).status, 200, "on loopback it does");

	stop.abort();
	await running;
	for (const started of [first!, second!]) {
		assert.ok(!alive(started.pid), "every OpenCode is stopped");
		assert.ok(!alive(started.grandchild), "and what it started");
	}
	await assert.rejects(fetch(`http://127.0.0.1:${port}/who`), "and katy no longer answers");
	assert.ok(f.errs.some((line) => line === "katy: stopped OpenCode for guest (katy is stopping)"));
	assert.ok(f.errs.some((line) => line === `katy: stopped OpenCode for ${ADA} (katy is stopping)`));
});

test("serve stops a user's idle instance and starts it again on the next request, and starts a guest's again after it dies, while katy keeps running", async (t) => {
	const f = fixture(t);
	writeFileSync(join(f.hero, "self", `${ADA}.md`), adaDoc);
	const endpoint = await modelServer(t, () => models("nosedive-qwen:4b"));
	const fake = fakeOpenCode(t, f.temp);
	killGrandchildren(t, fake);
	const port = await freePort();
	const stop = new AbortController();
	const running = serve(f.ctx, { settings: { endpoint }, hostname: "127.0.0.1", port, intervalSeconds: 60, allowOpencodeVersion: false }, stop.signal, { idleMs: 700, sweepMs: 100 });
	running.catch(() => undefined);
	await until(() => f.lines.length > 0, "the address");
	const who = async (cookie?: string) => JSON.parse((await ask(port, "GET", "/who", { cookie })).body) as { pid: number; user: string | null };

	const issued = await issueCode(f.ctx, "ada@example.com");
	const cookie = cookiesOf(await ask(port, "POST", "/.katy/sign-in/code", { form: { email: "ada@example.com", code: issued!.code } }));
	const first = await who(cookie);
	assert.equal(first.user, ADA);
	await until(() => !alive(first.pid), "the idle instance to be stopped", 10000);
	const guestPid = (await who()).pid;
	assert.ok(alive(guestPid), "the guest's stays");
	const second = await who(cookie);
	assert.equal(second.user, ADA);
	assert.notEqual(second.pid, first.pid, "started again by the next request");
	assert.ok(f.errs.some((line) => line === `katy: stopped OpenCode for ${ADA} (idle)`));

	// The guest dies by itself: the next request starts it again.
	process.kill(guestPid);
	await until(() => !alive(guestPid), "the guest to die");
	// A request in the instant before katy has noticed the death meets a closed port and gets a 502 page; the next one finds a new guest.
	await until(async () => (await who().catch(() => ({ pid: guestPid }))).pid !== guestPid, "a new guest", 10000);
	assert.ok(f.errs.some((line) => /OpenCode for guest ended by itself/.test(line)));
	assert.equal(await Promise.race([running.then(() => "stopped"), sleep(300).then(() => "running")]), "running", "katy itself kept running");
	stop.abort();
	await running;
});

test("a user's OpenCode gets KATY_USER, and the guest's never inherits one from the caller", () => {
	const base = { PATH: "/bin", KATY_USER: "someone-from-the-callers-shell" };
	assert.ok(!("KATY_USER" in openCodeEnvironment("/d", "/d/cwd", base)), "the guest has none, whatever the caller had");
	assert.equal(openCodeEnvironment("/d", "/d/cwd", base, "01a1dfe4-0000-7000-8000-000000000002").KATY_USER, "01a1dfe4-0000-7000-8000-000000000002");
});
