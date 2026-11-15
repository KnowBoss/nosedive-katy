import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { i01a1336a958f71c7beec4db3195c7966 as launch, i01a135419cdf7f3ba72a31c4092c5bb5 as loadSourceCape } from "nosedive-core";
import {
	BUILTIN_TOOLS,
	checkEndpoint,
	DEFAULT_SETTINGS,
	GUEST_PROMPT,
	KATY_TOOLS,
	opencodeConfig,
	opencodeEnv,
	PROMPT,
	TOOL_PERMISSIONS,
	toolName,
	toolsFor,
} from "./ia1126bbfe605526e9ea7455c4cef546b.ts";
import { TOOLS } from "./ifa21dbf1b6885f5aa647d78de6e60b0e.ts";

const CAPE = resolve(import.meta.dirname, "..");
const CAPE_ID = "01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1";
const CORE = "01a1336b-c0b8-7cde-b7c6-285196062297";
const HERO = "01a1dc5e-7d42-7230-842a-5297d68170f3";
const SERVER = { command: ["node", "cli.js", "katy", "mcp"], cwd: "/hero" };

type Config = {
	model: string;
	small_model: string;
	enabled_providers: string[];
	provider: Record<string, { npm: string; options: { baseURL: string }; models: Record<string, { limit: { context: number; output: number } }> }>;
	agents: Record<string, { system?: string; disabled?: boolean }>;
	mcp: { servers: Record<string, { type: string; command: string[]; cwd: string }> };
	permission: Record<string, string>;
	[key: string]: unknown;
};
const config = (settings: Parameters<typeof opencodeConfig>[0] = {}) => opencodeConfig(settings, SERVER) as Config;

/** What OpenCode decides for a tool: the last rule whose name is `*` or the tool's own. */
function decision(permission: Record<string, string>, tool: string): string | undefined {
	return Object.entries(permission).filter(([name]) => name === "*" || name === tool).map(([, action]) => action).at(-1);
}

test("the config has exactly one provider, at the configured endpoint, and the model and small model are its own", () => {
	const made = config();
	assert.deepEqual(Object.keys(made.provider), ["katy"]);
	assert.deepEqual(made.enabled_providers, ["katy"], "every other provider is off");
	const provider = made.provider.katy!;
	assert.equal(provider.npm, "@ai-sdk/openai-compatible");
	assert.equal(provider.options.baseURL, "http://127.0.0.1:11434/v1");
	assert.deepEqual(Object.keys(provider.models), ["nosedive-qwen:4b"]);
	assert.equal(made.model, "katy/nosedive-qwen:4b");
	assert.equal(made.small_model, "katy/nosedive-qwen:4b");
	assert.deepEqual(provider.models["nosedive-qwen:4b"]!.limit, { context: 16384, output: 4096 });
});

test("katy's MCP server is the only tool source, and one agent carries the prompt", () => {
	const made = config();
	assert.deepEqual(Object.keys(made.mcp.servers), ["katy"]);
	assert.deepEqual(made.mcp.servers.katy, { type: "local", command: SERVER.command, cwd: SERVER.cwd, timeout: { catalog: 30000, execution: 30000 } });
	assert.equal(made.default_agent, "katy");
	assert.equal(made.agents.katy!.system, PROMPT);
	for (const name of ["build", "plan", "general", "explore"]) assert.deepEqual(made.agents[name], { disabled: true });
});

test("the four read tools are allowed, run asks, nothing else is, and every built-in is denied", () => {
	const { permission } = config();
	assert.deepEqual(KATY_TOOLS, TOOLS.map((tool) => tool.name), "a tool added to katy mcp must be named in the config on purpose");
	assert.deepEqual(KATY_TOOLS.map(toolName), ["katy_status", "katy_search", "katy_read", "katy_actions", "katy_run"], "the names OpenCode shows the model");
	assert.deepEqual(TOOL_PERMISSIONS, { status: "allow", search: "allow", read: "allow", actions: "allow", run: "ask" });
	for (const tool of ["status", "search", "read", "actions"]) assert.equal(decision(permission, toolName(tool)), "allow", tool);
	assert.equal(decision(permission, "katy_run"), "ask", "the run tool asks the person, whatever the model says");
	for (const tool of BUILTIN_TOOLS) assert.equal(decision(permission, tool), "deny", tool);
	for (const unknown of ["codesearch", "apply_patch", "other_server_tool", "katy_run2", "katy_runs", "katy"]) assert.equal(decision(permission, unknown), "deny", `${unknown} is denied by the catch-all`);
	const allowed = Object.entries(permission).filter(([, action]) => action !== "deny");
	assert.deepEqual(allowed, [["katy_status", "allow"], ["katy_search", "allow"], ["katy_read", "allow"], ["katy_actions", "allow"], ["katy_run", "ask"]], "everything else is denied");
	for (const tool of ["bash", "edit", "write", "read", "webfetch", "websearch"]) assert.ok(BUILTIN_TOOLS.includes(tool), tool);
});

test("a guest's config has the four read tools and no run tool, from the same mapping as a user's, and its prompt says where to sign in", () => {
	const guest = opencodeConfig({}, SERVER, "guest") as Config;
	const user = opencodeConfig({}, SERVER, "user") as Config;
	assert.deepEqual(user, config(), "a user's is the one it always was");
	assert.deepEqual(toolsFor("guest").map(([tool]) => tool), ["status", "search", "read", "actions"]);
	assert.deepEqual(toolsFor("user").map(([tool]) => tool), KATY_TOOLS);
	const allowed = Object.entries(guest.permission).filter(([, action]) => action !== "deny");
	assert.deepEqual(allowed, [["katy_status", "allow"], ["katy_search", "allow"], ["katy_read", "allow"], ["katy_actions", "allow"]]);
	assert.ok(!("katy_run" in guest.permission), "absent, so OpenCode's catch-all denies it");
	assert.equal(decision(guest.permission, "katy_run"), "deny");
	assert.ok(!Object.values(guest.permission).includes("ask"), "nothing asks: nothing can be changed");
	for (const tool of BUILTIN_TOOLS) assert.equal(decision(guest.permission, tool), "deny", tool);
	assert.deepEqual(guest.mcp, user.mcp, "the same MCP server, which refuses run itself without KATY_USER");
	assert.equal(guest.agents.katy!.system, GUEST_PROMPT);
	assert.notEqual(GUEST_PROMPT, PROMPT);
	assert.doesNotMatch(GUEST_PROMPT, /katy_run/);
	assert.match(GUEST_PROMPT, /Nothing can be changed here/);
	assert.match(GUEST_PROMPT, /signing in/);
	assert.match(GUEST_PROMPT, /\/\.katy\//);
	for (const tool of toolsFor("guest")) assert.ok(GUEST_PROMPT.includes(toolName(tool[0])), tool[0]);
	assert.ok(GUEST_PROMPT.length < 1500, `${GUEST_PROMPT.length} characters`);
	const { [toolName("run")]: _run, ...rest } = user.permission;
	assert.deepEqual(rest, guest.permission, "the permissions differ by the run tool and by nothing else");
});

test("sharing, updates, snapshots, plugins and web access are off", () => {
	const made = config();
	assert.equal(made.share, "disabled");
	assert.equal(made.autoupdate, false);
	assert.equal(made.snapshots, false);
	assert.equal(made.permission.webfetch, "deny");
	assert.equal(made.permission.websearch, "deny");
	assert.equal(opencodeEnv("/x").OPENCODE_PURE, "1", "external plugins are off by environment, as 1.19.5 ignores a V2 `plugins`");
	// OpenCode 1.19.5 refuses a V2 `permissions` and ignores V2 `providers`, `policies`, `plugins`, `update` and `websearch`; see the memo.
	for (const key of ["permissions", "providers", "policies", "plugins", "plugin", "update", "websearch", "tools", "autoshare", "snapshot"]) assert.ok(!(key in made), `no ${key}`);
});

test("settings change the endpoint, the model and the limits", () => {
	const made = config({ endpoint: "http://192.168.1.50:8080/v1", model: "tiny:1b", context: 8192, output: 512 });
	assert.equal(made.provider.katy!.options.baseURL, "http://192.168.1.50:8080/v1");
	assert.deepEqual(Object.keys(made.provider.katy!.models), ["tiny:1b"]);
	assert.deepEqual(made.provider.katy!.models["tiny:1b"]!.limit, { context: 8192, output: 512 });
	assert.equal(made.model, "katy/tiny:1b");
	assert.equal(made.small_model, "katy/tiny:1b");
	assert.throws(() => config({ model: "has space" }), /model/);
	assert.throws(() => config({ model: "a#b" }), /model/);
	assert.throws(() => config({ context: 0 }), /context/);
	assert.throws(() => config({ output: 1.5 }), /output/);
});

test("the prompt is short and names the tools as OpenCode does", () => {
	assert.ok(PROMPT.length < 1500, `${PROMPT.length} characters`);
	for (const tool of KATY_TOOLS) assert.ok(PROMPT.includes(toolName(tool)), tool);
	for (const rule of [/before you answer/, /repo=<name> quid=<quid> path=<path>/, /inference/, /Never invent an action/, /katy_actions for the repo, copy one listed usage/, /fill every placeholder/, /katy_run with repo and that command, without "nosedive"/, /The person approves it first/, /cite the doc it changed/]) assert.match(PROMPT, rule);
	assert.doesNotMatch(PROMPT, /read-only/, "the build is no longer read-only");
});

test("loopback and private-network endpoints pass, public ones and host names are refused, and the override allows them", () => {
	const passes = [
		"http://localhost:11434/v1", "http://127.0.0.1:11434/v1", "http://127.8.9.10/v1", "http://10.0.0.5:8080", "http://172.16.0.1/v1", "http://172.31.255.255/v1",
		"http://192.168.1.50:11434/v1", "http://[::1]:11434/v1", "http://[fd12:3456::1]/v1", "http://[fc00::1]/v1", "http://[::ffff:127.0.0.1]/v1", "http://[::ffff:192.168.1.5]/v1",
		"https://192.168.1.50/v1", "http://2130706433/v1",
	];
	for (const endpoint of passes) assert.doesNotThrow(() => checkEndpoint(endpoint, false), endpoint);
	const refused = [
		"http://8.8.8.8/v1", "http://172.15.0.1/v1", "http://172.32.0.1/v1", "http://11.0.0.1/v1", "http://192.169.0.1/v1", "http://100.64.0.1/v1", "http://0.0.0.0/v1",
		"http://example.com/v1", "http://htpc/v1", "http://htpc.local/v1", "http://localhost.example.com/v1", "http://127.0.0.1.example.com/v1",
		"http://[2001:db8::1]/v1", "http://[::ffff:8.8.8.8]/v1", "http://[fe80::1]/v1",
	];
	for (const endpoint of refused) {
		assert.throws(() => checkEndpoint(endpoint, false), /not loopback or private-network.*--allow-remote-endpoint/, endpoint);
		assert.doesNotThrow(() => checkEndpoint(endpoint, true), `${endpoint} with the override`);
		assert.throws(() => config({ endpoint }), /--allow-remote-endpoint/, `config refuses ${endpoint}`);
		assert.equal(config({ endpoint, allowRemoteEndpoint: true }).provider.katy!.options.baseURL, endpoint);
	}
	for (const endpoint of ["not a url", "", "ftp://127.0.0.1/v1", "127.0.0.1:11434"]) assert.throws(() => checkEndpoint(endpoint, true), /URL|http/, endpoint);
});

test("the Modelfile builds the model the defaults name, with the context the config declares", () => {
	const modelfile = readFileSync(join(CAPE, "Modelfile"), "utf8");
	assert.match(modelfile, /^FROM qwen3\.5:4b$/m);
	assert.match(modelfile, new RegExp(`^PARAMETER num_ctx ${DEFAULT_SETTINGS.context}$`, "m"));
	assert.ok(modelfile.includes(`ollama create ${DEFAULT_SETTINGS.model} -f Modelfile`));
});

/** A hero and a user directory, both temporary; the usage writes under the second. */
function fixture(t: TestContext): { hero: string; user: string } {
	const temp = mkdtempSync(join(tmpdir(), "katy-config-"));
	t.after(() => rmSync(temp, { recursive: true, force: true }));
	const previous = process.env.NOSEDIVE_USER_DIR;
	const user = join(temp, "user");
	process.env.NOSEDIVE_USER_DIR = user;
	t.after(() => {
		if (previous === undefined) delete process.env.NOSEDIVE_USER_DIR;
		else process.env.NOSEDIVE_USER_DIR = previous;
	});
	const hero = join(temp, "hero");
	mkdirSync(join(hero, ".nosedive"), { recursive: true });
	mkdirSync(join(hero, "self"), { recursive: true });
	writeFileSync(join(hero, ".nosedive", "config.yaml"), `id: ${HERO}\nroots:\n  - self/${HERO}.md\n`);
	writeFileSync(join(hero, "self", `${HERO}.md`), `---\nkind: hero\nid: ${HERO}\nname: test-hero\ngist: "test hero"\nscopes:\n  - ${CORE}:\n      canonical: true\n---\n\n# test-hero\n`);
	return { hero, user };
}

async function run(hero: string, argv: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const cape = await loadSourceCape(CAPE, CAPE_ID, "nosedive-katy");
	const code = await launch(["katy", "config", ...argv], { cwd: hero, capes: [cape], out: (line) => out.push(line), err: (line) => err.push(line), stdin: async () => "" });
	return { code, out, err: err.join("\n") };
}

test("katy config writes valid JSON under the user directory, outside every repo, and prints the environment OpenCode needs", async (t) => {
	const { hero, user } = fixture(t);
	const { code, out, err } = await run(hero, ["--endpoint", "http://192.168.1.50:11434/v1", "--model", "m:1b", "--context", "8192", "--output", "1024"]);
	assert.equal(code, 0, err);

	const dir = join(user, "katy", HERO, "opencode");
	const file = join(dir, "opencode.json");
	assert.equal(out[0], `wrote ${file}`);
	const written = JSON.parse(readFileSync(file, "utf8")) as Config;
	assert.equal(written.model, "katy/m:1b");
	assert.equal(written.provider.katy!.options.baseURL, "http://192.168.1.50:11434/v1");
	assert.deepEqual(written.provider.katy!.models["m:1b"]!.limit, { context: 8192, output: 1024 });
	assert.equal(written.mcp.servers.katy!.cwd, hero, "the MCP server runs at the hero");
	assert.deepEqual(written.mcp.servers.katy!.command.slice(-2), ["katy", "mcp"]);
	assert.equal(written.mcp.servers.katy!.command[0], process.execPath);
	assert.ok(relative(hero, file).startsWith(".."), "the file is not inside the hero");
	assert.ok(!existsSync(join(hero, "opencode.json")) && !existsSync(join(hero, "opencode.jsonc")));

	const env = Object.fromEntries(out.slice(1).map((line) => /^env ([A-Z_]+)=(.*)$/.exec(line)!.slice(1) as [string, string]));
	assert.deepEqual(env, opencodeEnv(dir));
	assert.equal(env.OPENCODE_CONFIG, file);
	for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"]) assert.ok(env[name]!.startsWith(dir), `${name} is inside ${dir}`);
	for (const name of ["OPENCODE_PURE", "OPENCODE_DISABLE_PROJECT_CONFIG","OPENCODE_DISABLE_CLAUDE_CODE", "OPENCODE_DISABLE_EXTERNAL_SKILLS", "OPENCODE_DISABLE_AUTOUPDATE", "OPENCODE_DISABLE_MODELS_FETCH"]) {
		assert.equal(env[name], "1", name);
	}
});

test("katy config with no options writes the defaults, and a refused endpoint writes nothing unless allowed", async (t) => {
	const { hero, user } = fixture(t);
	const file = join(user, "katy", HERO, "opencode", "opencode.json");

	const refused = await run(hero, ["--endpoint", "http://example.com/v1"]);
	assert.equal(refused.code, 1);
	assert.match(refused.err, /not loopback or private-network.*--allow-remote-endpoint/);
	assert.ok(!existsSync(file), "nothing was written");

	const bad = await run(hero, ["--context", "lots"]);
	assert.equal(bad.code, 1);
	assert.match(bad.err, /--context takes a whole number/);

	const allowed = await run(hero, ["--endpoint", "http://example.com/v1", "--allow-remote-endpoint"]);
	assert.equal(allowed.code, 0, allowed.err);
	assert.equal((JSON.parse(readFileSync(file, "utf8")) as Config).provider.katy!.options.baseURL, "http://example.com/v1");

	const defaults = await run(hero, []);
	assert.equal(defaults.code, 0, defaults.err);
	const written = JSON.parse(readFileSync(file, "utf8")) as Config;
	assert.deepEqual(written, opencodeConfig({}, { command: [process.execPath, written.mcp.servers.katy!.command[1]!, "katy", "mcp"], cwd: hero }));
});
