import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import {
	dockPath,
	heroOf,
	i01a1bd8370eb761d998cc4d957a14cfd as dock,
	i01a1335487e477549d84a6fc2c901bf6 as describeCapeSource,
	i01a13354845c7253a55b60bba87285d8 as findKbDoc,
	i01a13dee4b1d78f7a699c3777bf63587 as readRepoConfig,
	i01a14fb092177d36a478d40a47166c97 as gateUsage,
	i01a18e40518e7f15a2066909dca2be43 as listKinds,
	reposOf,
	wornCapes,
	type Args,
	type Cape,
	type Ctx,
} from "nosedive-core";
import {
	findIndexedDocs,
	indexedRepos,
	indexRefreshedAt,
	readLinkEdges,
	refreshIndex,
	searchIndex,
	type LinkDocument,
	type LinkEdge,
	type SearchResult,
} from "./i8e9b8ed7bb20515aad7cbbe70544e1a7.ts";
import { findReachedRepos } from "./id6650520aeb8502795ba88127efcdab1.ts";
import { toolName } from "./ia1126bbfe605526e9ea7455c4cef546b.ts";
import { RunFailed, runText, i01a1dd1558187a4ab9150555aa7dc0cd as runListedCommand, parseCommandLine, type RunDeps } from "./i01a1dd1558187a4ab9150555aa7dc0cd.ts";

/** A longer body is cut, and the result says so. */
export const MAX_BODY_CHARS = 24000;
export const DEFAULT_SEARCH_LIMIT = 5;
export const MAX_SEARCH_LIMIT = 10;
const INDEX_SEARCH_CAP = 100;
const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

/** A mistake in a tool's input; the model gets the message back as a tool result and can correct itself. */
export class ToolInputError extends Error {}

export type StatusReport = {
	hero: string;
	refreshedAt: string | undefined;
	reached: { name: string; quid: string; docs: number | undefined }[];
	unreached: { name: string; quid: string; reason: string }[];
};
export type SearchReport = { query: string; results: SearchResult[] };
export type ReadReport = {
	doc: LinkDocument;
	frontMatter: string;
	body: string;
	bodyLength: number;
	cut: boolean;
	outgoing: LinkEdge[];
	incoming: LinkEdge[];
};

/** The one form every doc is named in, so a model can copy it exactly. */
export const cite = (doc: { repo: string; quid: string; path: string }) => `repo=${doc.repo} quid=${doc.quid} path=${doc.path}`;

/**
 * Reports the reached repos and the index state.
 *
 * @see kb/01a1dc31-f5c5-7044-a93d-f734ef99d689.md
 */
export async function katyStatus(ctx: Ctx): Promise<StatusReport> {
	const found = await findReachedRepos(ctx);
	await refreshIndex(ctx);
	const counts = new Map((await indexedRepos(ctx, { refresh: false })).map((repo) => [repo.quid, repo.docs]));
	return {
		hero: found.reached[0]!.name,
		refreshedAt: indexRefreshedAt(ctx)?.toISOString(),
		reached: found.reached.map((repo) => ({ name: repo.name, quid: repo.quid, docs: counts.get(repo.quid) })),
		unreached: found.unreached,
	};
}

/** Searches by plain words, then drops the excluded quids and applies the limit. */
export async function katySearch(ctx: Ctx, input: { query: string; repo?: string; exclude?: string[]; limit?: number }): Promise<SearchReport> {
	const limit = Math.min(Math.max(input.limit ?? DEFAULT_SEARCH_LIMIT, 1), MAX_SEARCH_LIMIT);
	const exclude = new Set(input.exclude ?? []);
	const found = await searchIndex(ctx, input.query, { repo: input.repo, limit: Math.min(limit + exclude.size, INDEX_SEARCH_CAP) });
	return { query: input.query, results: found.filter((result) => !exclude.has(result.quid)).slice(0, limit) };
}

function splitFrontMatter(raw: string): { frontMatter: string; body: string } {
	const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
	return match ? { frontMatter: match[1]!, body: raw.slice(match[0].length) } : { frontMatter: "", body: raw };
}

/** Reads one doc whole, with its link edges in both directions. */
export async function katyRead(ctx: Ctx, input: { quid: string; repo?: string }): Promise<ReadReport> {
	await refreshIndex(ctx);
	const held = await findIndexedDocs(ctx, input.quid, { refresh: false });
	if (!held.length) throw new ToolInputError(`no doc has quid ${input.quid}; use ${toolName("search")} to find a quid`);
	const wanted = input.repo?.trim().toLowerCase();
	const matches = wanted ? held.filter((doc) => doc.repo.toLowerCase() === wanted || doc.repoQuid.toLowerCase() === wanted) : held;
	if (wanted && !matches.length) throw new ToolInputError(`repo ${input.repo} does not hold ${input.quid}; repos that do: ${held.map((doc) => doc.repo).join(", ")}`);
	if (matches.length > 1) throw new ToolInputError(`quid ${input.quid} is in ${matches.length} repos; call again with repo set to one of: ${matches.map((doc) => doc.repo).join(", ")}`);
	const doc = matches[0]!;
	const directory = (await indexedRepos(ctx, { refresh: false })).find((repo) => repo.quid === doc.repoQuid)!.directory;
	const { frontMatter, body } = splitFrontMatter(readFileSync(join(directory, doc.path), "utf8"));
	const edges = await readLinkEdges(ctx, doc.quid, doc.repoQuid, { refresh: false });
	return {
		doc: edges.doc,
		frontMatter,
		body: body.slice(0, MAX_BODY_CHARS),
		bodyLength: body.length,
		cut: body.length > MAX_BODY_CHARS,
		outgoing: edges.outgoing,
		incoming: edges.incoming,
	};
}

const one = (text: string) => text.replace(/\s+/g, " ").trim();

/** An action named here is never listed, whichever cape has it: the work loop, and what sets up or serves a hero. */
const NEVER_ACTIONS = new Set(["jump", "land", "pack", "bail", "seed", "dock", "helm", "mint", "katy"]);
/** A cape named here, by repo or root name, lists nothing: the work cape as a whole, and katy's and helm's own. */
const NEVER_CAPES = /^(?:nosedive-)?(?:work|helm|katy)$/;
/** Of core's own actions only these are listed; the rest of core is left out until its status is decided. */
const CORE_ACTIONS = new Set(["crud"]);

/** The one place that says whether an action may ever be listed. @see kb/01a1dc31-f5c5-7044-a93d-f734ef99d689.md */
export function mayList(cape: { name: string; shortName?: string }, action: string, core: boolean, gate: boolean): boolean {
	if (NEVER_ACTIONS.has(action) || NEVER_CAPES.test(cape.name) || (cape.shortName !== undefined && NEVER_CAPES.test(cape.shortName))) return false;
	return gate || !core || CORE_ACTIONS.has(action);
}

export type ListedAction = {
	name: string;
	gist: string;
	kind: "crud" | "gate" | "cape";
	/** The cape whose repo holds the documenting doc, and the doc's quid. */
	cape: string;
	quid: string;
	usages: { text: string; summary?: string }[];
	/** For a gate, the kinds that link it. */
	kinds?: string[];
};
/** `repo` is the repo's name; `quid`, `directory` and `hero` say which it is, for a tool that acts in it. */
export type ActionsReport = { repo: string; quid: string; directory: string; hero: boolean; actions: ListedAction[]; notListed: { cape: string; reason: string }[] };

/** A cape's docs are cited by cape name and quid, as no cape's repo is one katy reaches. */
export const citeCape = (action: { cape: string; quid: string }) => `cape=${action.cape} quid=${action.quid}`;

const QUIDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** The quids of the docs a links list names as `<sect>.gate`. */
function gateIds(links: unknown, sect: string): string[] {
	if (!Array.isArray(links)) return [];
	return links.flatMap((link) =>
		link && typeof link === "object"
			? Object.entries(link as Record<string, { rel?: unknown } | null>)
					.filter(([, value]) => value?.rel === `${sect}.gate`)
					.flatMap(([target]) => target.match(QUIDS)?.at(-1) ?? [])
			: [],
	);
}

/**
 * Lists the actions katy may run in a repo: crud, the pass gates its kinds link, and the documented actions of the capes it wears.
 *
 * Worn capes are read from their source: the hero's dock of the cape's repo, or the local cape's directory.
 *
 * @see kb/01a1dc31-f5c5-7044-a93d-f734ef99d689.md
 */
export async function katyActions(ctx: Ctx, input: { repo?: string; action?: string }): Promise<ActionsReport> {
	const found = await findReachedRepos(ctx);
	const wanted = input.repo?.trim().toLowerCase();
	const target = wanted ? found.reached.find((repo) => repo.name.toLowerCase() === wanted || repo.quid.toLowerCase() === wanted) : found.reached[0];
	if (!target) {
		const why = found.unreached.find((repo) => repo.name.toLowerCase() === wanted || repo.quid.toLowerCase() === wanted);
		throw new ToolInputError(`repo ${input.repo} ${why ? `is not reached (${why.reason})` : "is unknown"}; repos: ${found.reached.map((repo) => repo.name).join(", ")}`);
	}
	const core = ctx.capes[0];
	if (!core) throw new Error("katy runs without core, which lists crud and the gates");
	const hero = heroOf(ctx);
	const bridge = readRepoConfig(target.directory)!;

	const worn: Cape[] = [];
	const notListed: ActionsReport["notListed"] = [];
	for (const each of wornCapes(bridge)) {
		const repoDoc = reposOf(hero).find((doc) => String(doc.fm.id) === each.id);
		const dir = each.dir ?? (repoDoc ? dockPath(hero, repoDoc) : undefined);
		const config = dir && existsSync(dir) ? readRepoConfig(dir) : undefined;
		if (!dir || !config) {
			notListed.push({ cape: each.name, reason: "not docked in the hero" });
			continue;
		}
		const source = describeCapeSource(dir);
		const shortName = config.root ? findKbDoc(config.kbDir, config.root)?.fm.name : undefined;
		worn.push({ id: each.id, owner: config.id, name: each.name, shortName: typeof shortName === "string" ? shortName : undefined, repoDir: dir, commit: "source", version: "source", docs: source.docs, index: {}, kinds: source.kinds });
	}

	const actions: ListedAction[] = [];
	const describe = (doc: Cape["docs"][string]) => doc.usages.map((usage) => ({ text: usage.text, ...(usage.description?.summary ? { summary: one(usage.description.summary) } : {}) }));
	const coreCrud = Object.entries(core.docs).find(([, doc]) => doc.kind === "action" && doc.name === "crud");
	if (coreCrud && coreCrud[1].usages.length) actions.push({ name: "crud", gist: one(coreCrud[1].gist), kind: "crud", cape: core.name, quid: coreCrud[0], usages: describe(coreCrud[1]) });

	// Pass's gates a kind of the repo links, as `nosedive pass` groups them; the hooks that run around crud are not runnable.
	const all = [core, ...worn];
	const kinds = listKinds(bridge, all).flatMap((group) => group.kinds);
	for (const cape of all) {
		for (const [quid, doc] of Object.entries(cape.docs)) {
			if (doc.kind !== "action" || !mayList(cape, doc.name, cape === core, true)) continue;
			const gates = doc.usages.flatMap((usage) => {
				const gate = gateUsage(usage.text);
				return gate && !gate.when ? [{ usage, sect: gate.sect }] : [];
			});
			const linking = new Set<string>();
			const kept = gates.filter(({ sect }) => {
				const linked = kinds.filter((kind) => gateIds((kind.meta as { links?: unknown }).links, sect).includes(quid));
				for (const kind of linked) linking.add(kind.spellings[0]!);
				return linked.length > 0;
			});
			if (kept.length) actions.push({ name: doc.name, gist: one(doc.gist), kind: "gate", cape: cape.name, quid, usages: describe({ ...doc, usages: kept.map(({ usage }) => usage) }), kinds: [...linking].sort() });
		}
	}

	const taken = new Set(Object.values(core.docs).flatMap((doc) => (doc.kind === "action" && doc.top ? [doc.name] : [])));
	for (const cape of worn) {
		for (const [quid, doc] of Object.entries(cape.docs)) {
			if (doc.kind !== "action" || !doc.top || taken.has(doc.name) || !mayList(cape, doc.name, false, false)) continue;
			if (doc.usages.length === 0 || doc.usages.some((usage) => gateUsage(usage.text))) continue;
			actions.push({ name: doc.name, gist: one(doc.gist), kind: "cape", cape: cape.name, quid, usages: describe(doc) });
		}
	}

	const asked = input.action?.trim();
	if (asked && !actions.some((action) => action.name === asked)) throw new ToolInputError(`repo ${target.name} has no listed action ${asked}; actions: ${actions.map((action) => action.name).join(", ")}`);
	return { repo: target.name, quid: target.quid, directory: target.directory, hero: target === found.reached[0], actions: asked ? actions.filter((action) => action.name === asked) : actions, notListed };
}

/**
 * Whether a usage of an action, as the actions tool lists it, is runnable in a repo; the run tool refuses whatever this says no to.
 *
 * An unknown repo, an unlisted action and a usage the action does not document all answer false.
 */
export async function katyRunnable(ctx: Ctx, input: { repo?: string; action: string; usage: string }): Promise<boolean> {
	let report: ActionsReport;
	try {
		report = await katyActions(ctx, { repo: input.repo, action: input.action });
	} catch (error) {
		if (error instanceof ToolInputError) return false;
		throw error;
	}
	return report.actions.some((action) => action.usages.some((usage) => one(usage.text) === one(input.usage)));
}

/** Fetches and fast-forwards one repo's dock as `nosedive dock` does, returning what dock said, which is nothing when it went well. */
async function syncDock(ctx: Ctx, quid: string): Promise<string[]> {
	const notes: string[] = [];
	await dock({ usage: "u9dfd0b735ec95af1948f2b3311749c52", args: { ref: quid }, ctx: { ...ctx, out: () => undefined, err: (note: string) => notes.push(note) } });
	return notes;
}

/**
 * Runs one command in a repo, held to the usages `katyActions` lists for it, then refreshes the index so the next search sees the change.
 *
 * A refusal or a failed run throws, with the whole report as its message, so the model gets it as an error result.
 *
 * @param deps What starts nosedive and how the dock is synced; tests replace them.
 * @see kb/01a1dd15-5699-7837-a3f9-3c4cae403560.md
 */
export async function katyRun(ctx: Ctx, input: { repo?: string; command: string }, deps: Partial<RunDeps> = {}): Promise<string> {
	// A line that cannot be parsed is refused before every repo is docked to list actions.
	parseCommandLine(input.command);
	const listing = await katyActions(ctx, { repo: input.repo });
	const report = await runListedCommand(
		{ command: input.command, listed: listing.actions, target: { name: listing.repo, directory: listing.directory, heroId: heroOf(ctx).id!, hero: listing.hero } },
		{ sync: () => syncDock(ctx, listing.quid), ...deps },
	);
	let refreshed = "index refreshed";
	try {
		await refreshIndex(ctx);
	} catch (error) {
		refreshed = `index refresh failed (${one(error instanceof Error ? error.message : String(error))}); katy_search may not show the change yet`;
	}
	const result = `${runText(report)}\n${refreshed}`;
	if (!report.ok) throw new RunFailed(result);
	return result;
}

export function statusText(report: StatusReport): string {
	return [
		`hero ${report.hero}`,
		`index refreshed ${report.refreshedAt ?? "never"}`,
		`reached repos ${report.reached.length}`,
		...report.reached.map((repo) => `- repo=${repo.name} quid=${repo.quid} docs=${repo.docs ?? "not indexed (run nosedive katy index)"}`),
		`unreached repos ${report.unreached.length}`,
		...report.unreached.map((repo) => `- repo=${repo.name} quid=${repo.quid} reason: ${repo.reason}`),
	].join("\n");
}

export function searchText(report: SearchReport): string {
	if (!report.results.length) return `no docs match "${report.query}"; try fewer or different words`;
	return [
		`${report.results.length} docs match "${report.query}", best first`,
		...report.results.flatMap((result, index) => [
			`${index + 1}. ${cite(result)}`,
			`   kind=${result.kind} name=${result.name}`,
			`   gist: ${one(result.gist)}`,
			`   excerpt: ${result.excerpt}`,
		]),
	].join("\n");
}

/** Without `detail`, a line per action and its usage lines; with it, each usage's summary and the gate's kinds too. */
export function actionsText(report: ActionsReport, detail: boolean): string {
	return [
		`repo ${report.repo}: ${report.actions.length} runnable action${report.actions.length === 1 ? "" : "s"}; run only a usage listed here`,
		...report.actions.flatMap((action) => [
			`- ${action.name}: ${action.gist} (${citeCape(action)})`,
			...(detail && action.kinds ? [`  gate of kinds: ${action.kinds.join(", ")}`] : []),
			...action.usages.flatMap((usage) => [`  ${usage.text}`, ...(detail && usage.summary ? [`    ${usage.summary}`] : [])]),
		]),
		...report.notListed.map((skipped) => `not listed: cape ${skipped.cape} (${skipped.reason})`),
	].join("\n");
}

const edgeText = (edge: LinkEdge) => `- rel=${edge.rel || "inline"} ${cite(edge)} name=${edge.name} gist: ${one(edge.gist)}`;

export function readText(report: ReadReport): string {
	const { doc } = report;
	return [
		`doc ${cite(doc)}`,
		`kind=${doc.kind} name=${doc.name}`,
		`gist: ${one(doc.gist)}`,
		"front matter:",
		report.frontMatter,
		"body:",
		report.body,
		...(report.cut ? [`[body cut at ${MAX_BODY_CHARS} of ${report.bodyLength} characters; ${toolName("read")} cannot return the rest, so cite path=${doc.path} instead]`] : []),
		`links out ${report.outgoing.length}`,
		...report.outgoing.map(edgeText),
		`links in ${report.incoming.length}`,
		...report.incoming.map(edgeText),
	].join("\n");
}

type Input = Record<string, unknown>;

function text(input: Input, key: string, required: boolean): string | undefined {
	const value = input[key];
	if (value === undefined) {
		if (required) throw new ToolInputError(`${key} is required`);
		return undefined;
	}
	if (typeof value !== "string" || !value.trim()) throw new ToolInputError(`${key} must be a non-empty string`);
	return value.trim();
}

function noOtherKeys(input: Input, allowed: string[]): void {
	const extra = Object.keys(input).filter((key) => !allowed.includes(key));
	if (extra.length) throw new ToolInputError(`unknown input ${extra.join(", ")}; allowed: ${allowed.join(", ") || "none"}`);
}

/** What the run tool says when KATY_USER is not in its environment, which is how a guest's instance is started. */
export const RUN_NEEDS_SIGN_IN = "katy_run is refused: nothing can be changed without signing in. Tell the person to sign in at the /.katy/ page of this address.";

export type McpTool = {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
	run(ctx: Ctx, input: Input, env?: NodeJS.ProcessEnv): Promise<string>;
};

export const TOOLS: McpTool[] = [
	{
		name: "status",
		description: "Show which repos katy reaches, how many docs each holds, which repos it could not reach and why, and when the index was last refreshed.",
		inputSchema: { type: "object", properties: {}, additionalProperties: false },
		async run(ctx, input) {
			noOtherKeys(input, []);
			return statusText(await katyStatus(ctx));
		},
	},
	{
		name: "search",
		description: `Search the kb docs of every reached repo by plain words. Returns the best docs, each with repo, quid, path, kind, name, gist and an excerpt. Use ${toolName("read")} to open one.`,
		inputSchema: {
			type: "object",
			properties: {
				query: { type: "string", description: "Plain words to look for." },
				repo: { type: "string", description: "Only this repo, by name." },
				exclude: { type: "array", items: { type: "string" }, description: "Quids of docs to leave out, such as ones already read." },
				limit: { type: "integer", minimum: 1, maximum: MAX_SEARCH_LIMIT, description: `How many docs to return; default ${DEFAULT_SEARCH_LIMIT}.` },
			},
			required: ["query"],
			additionalProperties: false,
		},
		async run(ctx, input) {
			noOtherKeys(input, ["query", "repo", "exclude", "limit"]);
			const exclude = input.exclude;
			if (exclude !== undefined && (!Array.isArray(exclude) || exclude.some((quid) => typeof quid !== "string"))) throw new ToolInputError("exclude must be a list of quid strings");
			const limit = input.limit;
			if (limit !== undefined && (typeof limit !== "number" || !Number.isInteger(limit))) throw new ToolInputError("limit must be a whole number");
			return searchText(await katySearch(ctx, { query: text(input, "query", true)!, repo: text(input, "repo", false), exclude: exclude as string[] | undefined, limit }));
		},
	},
	{
		name: "read",
		description: "Read one doc whole by quid: front matter, body, and the docs it links to and from. Set repo only when told the quid is in several repos.",
		inputSchema: {
			type: "object",
			properties: {
				quid: { type: "string", description: `The doc's quid, as ${toolName("search")} gave it.` },
				repo: { type: "string", description: "Repo name, only to choose between repos that hold the same quid." },
			},
			required: ["quid"],
			additionalProperties: false,
		},
		async run(ctx, input) {
			noOtherKeys(input, ["quid", "repo"]);
			return readText(await katyRead(ctx, { quid: text(input, "quid", true)!, repo: text(input, "repo", false) }));
		},
	},
	{
		name: "actions",
		description: "List the nosedive actions that may be run in a repo: crud, gates and worn-cape actions, each with its exact usages and the doc that documents it. Run nothing else.",
		inputSchema: {
			type: "object",
			properties: {
				repo: { type: "string", description: "Repo name; the hero when omitted." },
				action: { type: "string", description: "One action's name, to see only it with its usages in full." },
			},
			additionalProperties: false,
		},
		async run(ctx, input) {
			noOtherKeys(input, ["repo", "action"]);
			const action = text(input, "action", false);
			return actionsText(await katyActions(ctx, { repo: text(input, "repo", false), action }), action !== undefined);
		},
	},
	{
		name: "run",
		description: `Run one nosedive command in a repo after the person approves it. Copy a usage from ${toolName("actions")}, fill every placeholder, and leave out "nosedive". Anything not listed is refused.`,
		inputSchema: {
			type: "object",
			properties: {
				repo: { type: "string", description: "Repo name. Katy never writes in the hero itself, so name one of the hero's repos." },
				command: { type: "string", description: `One command line as listed by ${toolName("actions")}, for example: crud <quid> --gist "the new gist"` },
			},
			required: ["command"],
			additionalProperties: false,
		},
		async run(ctx, input, env = process.env) {
			// A guest's instance has no KATY_USER; its config has no run tool either, and this is the second lock.
			if (!env.KATY_USER) throw new ToolInputError(RUN_NEEDS_SIGN_IN);
			noOtherKeys(input, ["repo", "command"]);
			return katyRun(ctx, { repo: text(input, "repo", false), command: text(input, "command", true)! });
		},
	},
];

type Reply = { jsonrpc: "2.0"; id: string | number | null; result?: unknown; error?: { code: number; message: string } };

const success = (id: Reply["id"], value: unknown): Reply => ({ jsonrpc: "2.0", id, result: value });
const failure = (id: Reply["id"], code: number, message: string): Reply => ({ jsonrpc: "2.0", id, error: { code, message } });
const toolResult = (message: string, isError = false) => ({ content: [{ type: "text", text: message }], isError });

async function callTool(ctx: Ctx, id: Reply["id"], params: unknown): Promise<Reply> {
	const { name, arguments: input = {} } = (params && typeof params === "object" ? params : {}) as { name?: unknown; arguments?: unknown };
	const tool = TOOLS.find((candidate) => candidate.name === name);
	if (!tool) return failure(id, -32602, `unknown tool ${String(name)}; tools: ${TOOLS.map((candidate) => candidate.name).join(", ")}`);
	try {
		if (!input || typeof input !== "object" || Array.isArray(input)) throw new ToolInputError("arguments must be an object");
		return success(id, toolResult(await tool.run(ctx, input as Input)));
	} catch (error) {
		return success(id, toolResult(error instanceof Error ? error.message : String(error), true));
	}
}

/** Answers one line of input; undefined when nothing is owed (a blank line or a notification). */
export async function handleLine(ctx: Ctx, line: string): Promise<Reply | undefined> {
	if (!line.trim()) return undefined;
	let message: unknown;
	try {
		message = JSON.parse(line);
	} catch (error) {
		return failure(null, -32700, `parse error: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (!message || typeof message !== "object" || Array.isArray(message)) return failure(null, -32600, "invalid request: expected one JSON object per line");
	const { id, method, params } = message as { id?: unknown; method?: unknown; params?: { protocolVersion?: string } };
	if (id === undefined) return undefined;
	if (typeof id !== "string" && typeof id !== "number") return failure(null, -32600, "invalid request: id must be a string or number");
	if (typeof method !== "string") return failure(id, -32600, "invalid request: method must be a string");
	switch (method) {
		case "initialize": {
			const asked = params?.protocolVersion;
			return success(id, {
				protocolVersion: asked && PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
				capabilities: { tools: { listChanged: false } },
				serverInfo: { name: "katy", version: "0.1.0" },
				instructions: "Access to the kb docs of one nosedive hero. Search first, read what matters, and cite repo, quid and path. Change a doc only with the run tool, using a usage the actions tool lists.",
			});
		}
		case "ping":
			return success(id, {});
		case "tools/list":
			return success(id, { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
		case "tools/call":
			return callTool(ctx, id, params);
		default:
			return failure(id, -32601, `method not found: ${method}`);
	}
}

/** Answers each line in order with one JSON line on ctx.out. */
export async function serveMcp(ctx: Ctx, lines: AsyncIterable<string>): Promise<void> {
	for await (const line of lines) {
		const reply = await handleLine(ctx, line);
		if (reply) ctx.out(JSON.stringify(reply));
	}
}

/**
 * Serves katy's tools over MCP on stdio
 *
 * Reads newline-delimited JSON-RPC from stdin and answers on stdout with the status, search, read, actions and run tools, until stdin closes. Core's ctx.stdin() waits for end of input, so this reads process.stdin by line itself.
 *
 * @param args What the usage matched: nothing to bind.
 * @param ctx Where it runs, and how it reads and prints.
 * @returns Nothing; it ends when stdin does.
 * @see kb/01a1dc31-f5c5-7044-a93d-f734ef99d689.md
 * @nosedive-feat 01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1
 */
export async function ifa21dbf1b6885f5aa647d78de6e60b0e(args: Args, ctx: Ctx): Promise<void> {
	void args;
	await serveMcp(ctx, createInterface({ input: process.stdin, crlfDelay: Infinity }));
}
