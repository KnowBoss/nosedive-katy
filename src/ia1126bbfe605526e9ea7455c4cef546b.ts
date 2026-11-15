import { mkdirSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import { heroOf, userDir, type Args, type Ctx } from "nosedive-core";

/** What katy's OpenCode config is made from. */
export type ConfigSettings = {
	/** The OpenAI-compatible base URL of the model server. */
	endpoint: string;
	/** The model's name at that server. */
	model: string;
	context: number;
	output: number;
	/** Allows an endpoint that is neither loopback nor private-network. */
	allowRemoteEndpoint: boolean;
};

/** The Ollama endpoint, and the model that `Modelfile` builds with `ollama create nosedive-qwen:4b -f Modelfile`. */
export const DEFAULT_SETTINGS: ConfigSettings = {
	endpoint: "http://127.0.0.1:11434/v1",
	model: "nosedive-qwen:4b",
	context: 16384,
	output: 4096,
	allowRemoteEndpoint: false,
};

export const ALLOW_REMOTE_FLAG = "--allow-remote-endpoint";
export const PROVIDER = "katy";
export const SERVER = "katy";
/** The tools `katy mcp` serves by their own names, each with what OpenCode does when the model calls it: the one place that says which tools there are and which need the person's approval. A tool added there stays denied until it is named here. */
export const TOOL_PERMISSIONS = { status: "allow", search: "allow", read: "allow", actions: "allow", run: "ask" } as const;
export const KATY_TOOLS: string[] = Object.keys(TOOL_PERMISSIONS);
/** What OpenCode calls an MCP server's tool: the server's name, then the tool's; the one place a tool's name is spelled for the model. */
export const toolName = (tool: string) => `${SERVER}_${tool}`;
/** The key of the one OpenCode every browser that has not signed in shares; a signed-in user's is their quid. */
export const GUEST = "guest";
/** Who an OpenCode instance is for: a guest reads, a user may also ask to change things. */
export type Role = "guest" | "user";
/** The tools a role is given, from the one mapping: a guest gets what needs no approval, so no tool that changes anything. */
export const toolsFor = (role: Role): [string, "allow" | "ask"][] => Object.entries(TOOL_PERMISSIONS).filter(([, action]) => role === "user" || action === "allow");

/** Every built-in tool and gated capability of OpenCode 1.19.5 that the config denies by name, besides the catch-all `*`. */
export const BUILTIN_TOOLS = [
	"bash", "edit", "write", "read", "glob", "grep", "list", "task", "todowrite", "question", "webfetch", "websearch", "lsp", "skill",
	"plan_enter", "plan_exit", "external_directory", "doom_loop",
];

/** The agents OpenCode ships that katy's own replaces. */
const BUILTIN_AGENTS = ["build", "plan", "general", "explore"];

/** The one prompt katy's agent has. Short on purpose: a 4B model follows a few exact rules, not a manual. */
export const PROMPT = `You answer questions from the knowledge base of one nosedive hero. Your only tools are ${KATY_TOOLS.map(toolName).join(", ")}.
1. Search before you answer: call ${toolName("search")} with a few plain words.
2. When details matter, call ${toolName("read")} on the best match, by quid.
3. End with a citation line for each doc you used, copied exactly from the tool result: repo=<name> quid=<quid> path=<path>. Never invent a citation.
4. State what the docs say; label anything else as inference. If nothing matches, say so.
5. To change something, call ${toolName("actions")} for the repo, copy one listed usage and fill every placeholder from the docs or the person's words, then call ${toolName("run")} with repo and that command, without "nosedive". The person approves it first. Never invent an action or an argument. Say what ran and cite the doc it changed.`;

/** What a guest's agent is told: the same as PROMPT with no way to change anything, and where to sign in. */
export const GUEST_PROMPT = `You answer questions from the knowledge base of one nosedive hero. Your only tools are ${toolsFor("guest").map(([tool]) => toolName(tool)).join(", ")}.
1. Search before you answer: call ${toolName("search")} with a few plain words.
2. When details matter, call ${toolName("read")} on the best match, by quid.
3. End with a citation line for each doc you used, copied exactly from the tool result: repo=<name> quid=<quid> path=<path>. Never invent a citation.
4. State what the docs say; label anything else as inference. If nothing matches, say so.
5. Nothing can be changed here and you have no tool that changes anything. If asked to change something, say that signing in is how to change things: open the /.katy/ page of this address. Do not try anything else.`;

/** How OpenCode is told to start katy's MCP server. */
export type McpServer = { command: string[]; cwd: string };

const IPV4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/;

function privateIPv4(host: string): boolean {
	const [a, b] = IPV4.exec(host)!.slice(1).map(Number) as [number, number];
	return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function privateIPv6(host: string): boolean {
	// URL spells an IPv4-mapped address as two hex groups: ::ffff:7f00:1.
	const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
	if (mapped) {
		const high = parseInt(mapped[1]!, 16);
		const low = parseInt(mapped[2]!, 16);
		return privateIPv4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
	}
	return host === "::1" || /^f[cd][0-9a-f]{2}:/.test(host);
}

/**
 * Refuses a model endpoint that is not loopback or private-network, unless allowed.
 *
 * A host name is never resolved: only `localhost` passes by name, since a name cannot be known to stay private.
 *
 * @see kb/01a1dc5a-62d4-7a93-977a-99c84af125a4.md
 */
export function checkEndpoint(endpoint: string, allowRemote: boolean): void {
	let url: URL;
	try {
		url = new URL(endpoint);
	} catch {
		throw new Error(`endpoint ${JSON.stringify(endpoint)} is not a URL`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`endpoint ${endpoint} must be an http or https URL`);
	if (allowRemote) return;
	const host = url.hostname.replace(/^\[|\]$/g, "");
	const kind = isIP(host);
	const local = host === "localhost" || (kind === 4 && privateIPv4(host)) || (kind === 6 && privateIPv6(host));
	if (!local) throw new Error(`endpoint ${endpoint} is not loopback or private-network, so katy refuses it: pass ${ALLOW_REMOTE_FLAG} to allow it`);
}

/** The settings, checked; the first thing wrong is the error. */
export function checkSettings(settings: ConfigSettings): ConfigSettings {
	checkEndpoint(settings.endpoint, settings.allowRemoteEndpoint);
	if (!settings.model || /[#\s]/.test(settings.model)) throw new Error(`model ${JSON.stringify(settings.model)} must be a name with no spaces or #`);
	for (const [name, value] of [["context", settings.context], ["output", settings.output]] as const) {
		if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} must be a positive whole number of tokens, not ${String(value)}`);
	}
	return settings;
}

/**
 * Makes OpenCode's config for katy from plain settings.
 *
 * The V2 schema's keys wherever OpenCode 1.19.5 honours them, and its V1 key where it does not; the memo names each of those.
 *
 * @see kb/01a1dc5a-62d4-7a93-977a-99c84af125a4.md
 */
export function opencodeConfig(given: Partial<ConfigSettings>, server: McpServer, role: Role = "user"): Record<string, unknown> {
	const settings = checkSettings({ ...DEFAULT_SETTINGS, ...given });
	const model = `${PROVIDER}/${settings.model}`;
	return {
		$schema: "https://opencode.ai/config.json",
		model,
		small_model: model,
		default_agent: "katy",
		share: "disabled",
		autoupdate: false,
		snapshots: false,
		enabled_providers: [PROVIDER],
		provider: {
			[PROVIDER]: {
				npm: "@ai-sdk/openai-compatible",
				name: "katy's local model",
				options: { baseURL: settings.endpoint },
				models: { [settings.model]: { name: settings.model, limit: { context: settings.context, output: settings.output } } },
			},
		},
		agents: {
			katy: role === "guest"
				? { system: GUEST_PROMPT, mode: "primary", description: "Answers from the kb" }
				: { system: PROMPT, mode: "primary", description: "Answers from the kb, and changes it when the person approves" },
			...Object.fromEntries(BUILTIN_AGENTS.map((name) => [name, { disabled: true }])),
		},
		mcp: { servers: { [SERVER]: { type: "local", command: server.command, cwd: server.cwd, timeout: { catalog: 30000, execution: 30000 } } } },
		// OpenCode's last matching rule wins, so deny first and allow or ask for katy's tools last.
		permission: {
			"*": "deny",
			...Object.fromEntries(BUILTIN_TOOLS.map((tool) => [tool, "deny"])),
			...Object.fromEntries(toolsFor(role).map(([tool, action]) => [toolName(tool), action])),
		},
	};
}

/** Where katy keeps what OpenCode reads and writes for a hero: beside the index, outside every repo. */
export const opencodeDir = (heroId: string) => join(userDir(), "katy", heroId, "opencode");

/**
 * What OpenCode must be started with to read only katy's config.
 *
 * Left alone, OpenCode merges its global config, reads the credentials in its user data directory, loads external plugins, and takes project files and skills from the directories above where it runs; each variable here shuts one of those out.
 *
 * @see kb/01a1dc5a-62d4-7a93-977a-99c84af125a4.md
 */
export function opencodeEnv(dir: string): Record<string, string> {
	return {
		OPENCODE_CONFIG: join(dir, "opencode.json"),
		XDG_CONFIG_HOME: join(dir, "xdg", "config"),
		XDG_DATA_HOME: join(dir, "xdg", "data"),
		XDG_CACHE_HOME: join(dir, "xdg", "cache"),
		XDG_STATE_HOME: join(dir, "xdg", "state"),
		OPENCODE_PURE: "1",
		OPENCODE_DISABLE_PROJECT_CONFIG: "1",
		OPENCODE_DISABLE_CLAUDE_CODE: "1",
		OPENCODE_DISABLE_EXTERNAL_SKILLS: "1",
		OPENCODE_DISABLE_AUTOUPDATE: "1",
		OPENCODE_DISABLE_MODELS_FETCH: "1",
	};
}

export function whole(name: string, value: unknown, unit = "of tokens"): number | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "string" || !/^\d+$/.test(value)) throw new Error(`--${name} takes a whole number ${unit}`);
	return Number(value);
}

export function text(name: string, value: unknown): string | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "string") throw new Error(`--${name} takes a value`);
	return value;
}

/** The settings options of `katy config` and `katy serve`: the same ones, read once here. */
export function settingsFromArgs(args: Args): Partial<ConfigSettings> {
	const given: Partial<ConfigSettings> = { allowRemoteEndpoint: args.allowRemoteEndpoint === true };
	const endpoint = text("endpoint", args.endpoint);
	const model = text("model", args.model);
	const context = whole("context", args.context);
	const output = whole("output", args.output);
	if (endpoint !== undefined) given.endpoint = endpoint;
	if (model !== undefined) given.model = model;
	if (context !== undefined) given.context = context;
	if (output !== undefined) given.output = output;
	return given;
}

/**
 * Writes the config for the hero under the user directory, with the MCP server started as this process was, and says where.
 *
 * With no key it is the user's config beside the index, as `katy config` prints it; with a key, an instance's own under that key's directory, and the guest's has no run tool.
 */
export function writeOpencodeConfig(ctx: Ctx, given: Partial<ConfigSettings>, key?: string): { dir: string; file: string } {
	const hero = heroOf(ctx);
	const dir = key === undefined ? opencodeDir(hero.id!) : join(opencodeDir(hero.id!), key);
	const config = opencodeConfig(given, { command: [process.execPath, process.argv[1]!, "katy", "mcp"], cwd: hero.dir }, key === GUEST ? "guest" : "user");
	mkdirSync(dir, { recursive: true });
	const file = join(dir, "opencode.json");
	writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
	return { dir, file };
}

/**
 * Writes the OpenCode config katy runs with
 *
 * Makes the config from the settings given as options (the defaults are Ollama on this machine and the model its Modelfile builds), refuses an endpoint that is not loopback or private-network unless `--allow-remote-endpoint` is given, writes it under the user directory beside the hero's index, and prints where, with the environment OpenCode must be started with to read only it.
 *
 * @param args What the usage matched: the optional settings.
 * @param ctx Where it runs, and how it reads and prints.
 * @returns Nothing; it throws to fail.
 * @see kb/01a1dc5a-62d4-7a93-977a-99c84af125a4.md
 * @nosedive-feat 01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1
 */
export async function ia1126bbfe605526e9ea7455c4cef546b(args: Args, ctx: Ctx): Promise<void> {
	const { dir, file } = writeOpencodeConfig(ctx, settingsFromArgs(args));
	ctx.out(`wrote ${file}`);
	for (const [name, value] of Object.entries(opencodeEnv(dir))) ctx.out(`env ${name}=${value}`);
}
