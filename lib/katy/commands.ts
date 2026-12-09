import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { KatyError } from "./channel.ts";
import { START_HINT } from "./apps.ts";
import { harnessNotes } from "./harness.ts";
import { findHero, heroChannel, type Hero } from "./hero.ts";
import { PLAYBOOK } from "./playbook.ts";
import { queue, status } from "./status.ts";

/**
 * Katy's command surface: one table both the CLI (`nosedive katy:<name>`) and `katy:rpc` (JSON lines over stdio) serve,
 * so helm, the bridge and an agent harness all speak the same JSON. A command takes named params and resolves to a JSON
 * object; it throws a KatyError (or any error) to fail.
 */
export type Params = Record<string, unknown>;
export type Env = { cwd: string; env?: NodeJS.ProcessEnv; now?: () => number };
/** Who runs a command: the session that is katy, the apps the pilot talks through, or either. */
export type Side = "katy" | "app" | "both";
export type Command = { name: string; usage: string; side: Side; gist: string; run(params: Params, env: Env): Promise<Record<string, unknown>> };

/** A wait shorter than a shell's usual two-minute limit on one command, so any harness can run it as is. */
export const WAIT_DEFAULT = 110;

function str(params: Params, name: string, required = true): string {
	const value = params[name];
	if (Array.isArray(value)) return value.join(" ");
	if (typeof value === "string" && value.trim()) return value;
	if (typeof value === "number") return String(value);
	if (required) throw new KatyError(`Give <${name}>.`, 400, "invalid");
	return "";
}

function list(params: Params, name: string): string[] {
	const value = params[name];
	if (Array.isArray(value)) return value.map(String);
	if (typeof value === "string" && value) return [value];
	return [];
}

function flag(params: Params, name: string): boolean {
	const camel = name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
	return params[name] === true || params[camel] === true || params[name] === "true";
}

function pilot(params: Params) {
	const via = str(params, "via", false) || undefined;
	const device = str(params, "device", false) || undefined;
	return { user: str(params, "pilot"), ...(device ? { device } : {}), ...(via ? { via } : {}) };
}

function open(env: Env): { hero: Hero; channel: ReturnType<typeof heroChannel> } {
	const hero = findHero(env.cwd, env.env);
	return { hero, channel: heroChannel(hero, env.now) };
}

/** The hero's own rules for agents, and what its pilot taught katy before, that exist. */
function rules(hero: Hero): string[] {
	return ["KATY.md", "AGENTS.md", "CLAUDE.md", "ORCHESTRATION.md"].filter((name) => existsSync(join(hero.dir, name))).map((name) => join(hero.dir, name));
}

/** Katy's local brain: one file in the hero's gitignored local dir, and whether an old `brain/` folder or `CONTEXT.md` is still there to fold in. */
function brain(hero: Hero): { path: string; exists: boolean; oldFolder: boolean; oldContext: boolean } {
	const path = join(hero.local, "BRAIN.md");
	return { path, exists: existsSync(path), oldFolder: existsSync(join(hero.local, "brain")), oldContext: existsSync(join(hero.local, "CONTEXT.md")) };
}

export const COMMANDS: Command[] = [
	{
		name: "onboard", side: "katy", usage: "onboard [--session <id>] [--harness <name>]",
		gist: "Teaches a fresh agent session how to be katy: the playbook, the hero, its rules, katy's commands and what waits",
		async run(params, env) {
			const { hero, channel } = open(env);
			const session = str(params, "session", false);
			const harness = str(params, "harness", false) || "<harness>";
			const presence = await channel.presence();
			const katyMd = join(hero.dir, "KATY.md");
			const you = !session ? null : "session" in presence && presence.session === session ? "connected" : "not-connected";
			const mode = "mode" in presence ? presence.mode : null;
			const apps = channel.apps();
			return {
				hero: { id: hero.id, name: hero.name, title: hero.title, dir: hero.dir },
				katy: presence,
				you,
				apps,
				queue: queue(await channel.items(1000)),
				playbook: PLAYBOOK,
				harness: harnessNotes(harness === "<harness>" ? "" : harness),
				taught: existsSync(katyMd) ? readFileSync(katyMd, "utf8") : null,
				rules: rules(hero),
				brain: brain(hero),
				commands: COMMANDS.filter((command) => command.side !== "app").map(({ name, usage, gist }) => ({ command: `nosedive katy:${name}`, usage: `katy:${usage}`, gist })),
				// Chat mode is the default: no wait, the session's own turns are the loop. Hook mode is for words naming an app.
				next: you === "connected"
					? mode === "hook" ? [`nosedive katy:wait ${session}`] : [`nosedive katy:status`]
					: [`nosedive katy:connect ${session || "<session>"} --harness ${harness}`, `nosedive katy:status`],
				hook: {
					connect: `nosedive katy:connect ${session || "<session>"} --harness ${harness} --mode hook`,
					apps: apps.map(({ name }) => name),
					...(apps.length ? {} : { hint: START_HINT }),
				},
			};
		},
	},
	{
		name: "connect", side: "katy", usage: "connect <session> [--harness <name>] [--mode <mode>] [--take-over]",
		gist: "Makes an agent session katy, refusing while another holds it unless --take-over",
		async run(params, env) {
			const { channel } = open(env);
			const result = await channel.connect(str(params, "session"), str(params, "harness", false), flag(params, "take-over"), str(params, "mode", false));
			return { ...result, queue: queue(await channel.items(1000)) };
		},
	},
	{
		name: "mode", side: "katy", usage: "mode <session> <mode>",
		gist: "Switches katy between chat mode (in the agent session) and hook mode (through an app such as brij) without reconnecting",
		async run(params, env) {
			const { channel } = open(env);
			return { ...await channel.mode(str(params, "session"), str(params, "mode")), queue: queue(await channel.items(1000)) };
		},
	},
	{
		name: "disconnect", side: "katy", usage: "disconnect <session>",
		gist: "Ends katy's connection; helm keeps working without it",
		async run(params, env) {
			await open(env).channel.disconnect(str(params, "session"));
			return { disconnected: true };
		},
	},
	{
		name: "wait", side: "katy", usage: "wait <session> [--timeout <seconds>]",
		gist: "In hook mode, waits for the pilot (110 s by default) and returns their messages and answers",
		async run(params, env) {
			const raw = params.timeout;
			const seconds = raw === undefined || raw === "" ? WAIT_DEFAULT : Number(raw);
			if (!Number.isFinite(seconds) || seconds < 0 || seconds > 3600) throw new KatyError("--timeout takes 0 to 3600 seconds.", 400, "invalid");
			const inbound = await open(env).channel.wait(str(params, "session"), seconds * 1000);
			return { inbound, ...(inbound.length ? {} : { hint: "Nothing from the pilot: run katy:wait again." }) };
		},
	},
	{
		name: "say", side: "katy", usage: "say <session> <text> [--thread <id>]",
		gist: "Katy tells the pilot something (markdown), optionally inside a thread",
		async run(params, env) {
			return open(env).channel.say(str(params, "session"), str(params, "text"), params.thread);
		},
	},
	{
		name: "ask", side: "katy", usage: "ask <session> <question> <options>... [--thread <id>]",
		gist: "Katy asks the pilot a question with buttons; each option gets a minted id",
		async run(params, env) {
			return open(env).channel.ask(str(params, "session"), str(params, "question"), list(params, "options"), params.thread);
		},
	},
	{
		name: "word", side: "both", usage: "word <option>",
		gist: "Confirms the pilot chose an option on their own device; fails if they did not",
		async run(params, env) {
			const option = str(params, "option");
			const word = await open(env).channel.word(option);
			if (!word) throw new KatyError(`The pilot has not chosen option ${option}.`, 404, "no-word");
			return { word };
		},
	},
	{
		name: "status", side: "both", usage: "status",
		gist: "The hero at a glance: katy's connection, what waits for katy, worktrees and docks",
		async run(_params, env) {
			const { hero, channel } = open(env);
			return status(hero, channel);
		},
	},
	{
		name: "thread", side: "app", usage: "thread [--limit <n>]",
		gist: "The conversation as an app shows it, oldest first, with katy's connection",
		async run(params, env) {
			const { channel } = open(env);
			const limit = params.limit === undefined || params.limit === "" ? 200 : Number(params.limit);
			if (!Number.isInteger(limit) || limit < 1 || limit > 5000) throw new KatyError("--limit takes 1 to 5000.", 400, "invalid");
			return { katy: await channel.presence(), items: await channel.items(limit) };
		},
	},
	{
		name: "tell", side: "app", usage: "tell <text> --pilot <user> [--device <id>] [--via <app>] [--thread <id>]",
		gist: "The pilot tells katy something; it waits for katy's next wait, even while katy is disconnected",
		async run(params, env) {
			return open(env).channel.tell(str(params, "text"), pilot(params), params.thread);
		},
	},
	{
		name: "braindump", side: "app", usage: "braindump",
		gist: "Queues a braindump request for Katy",
		async run(_params, env) {
			const { hero, channel } = open(env);
			return { ...(await channel.tell("braindump", { user: hero.name })), brain: brain(hero).path };
		},
	},
	{
		name: "answer", side: "app", usage: "answer <question> <option> --pilot <user> [--device <id>] [--via <app>]",
		gist: "The pilot's word: picks one option of katy's open question",
		async run(params, env) {
			return open(env).channel.answer(str(params, "question"), str(params, "option"), pilot(params));
		},
	},
	{
		name: "withdraw", side: "app", usage: "withdraw <id>",
		gist: "Takes back a message of the pilot's that katy has not read yet",
		async run(params, env) {
			return open(env).channel.withdraw(str(params, "id"));
		},
	},
];

export const BY_NAME = new Map(COMMANDS.map((command) => [command.name, command]));

/** What a failure prints: its message, a stable code an app can branch on, and an HTTP-like status. */
export function failure(error: unknown) {
	const known = error as { code?: unknown; status?: unknown };
	return {
		ok: false as const,
		error: error instanceof Error ? error.message : String(error),
		code: typeof known?.code === "string" ? known.code : "error",
		status: typeof known?.status === "number" ? known.status : 500,
	};
}

export async function runCommand(name: string, params: Params, env: Env): Promise<Record<string, unknown>> {
	const command = BY_NAME.get(name);
	if (!command) throw new KatyError(`katy has no command ${JSON.stringify(name)}: one of ${COMMANDS.map((each) => each.name).join(", ")}, rpc.`, 404, "unknown-command");
	return { ok: true, ...await command.run(params, env) };
}
