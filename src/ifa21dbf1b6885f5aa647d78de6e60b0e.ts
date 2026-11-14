import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Args, Ctx } from "nosedive-core";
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
	if (!held.length) throw new ToolInputError(`no doc has quid ${input.quid}; use katy_search to find a quid`);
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
		...(report.cut ? [`[body cut at ${MAX_BODY_CHARS} of ${report.bodyLength} characters; katy_read cannot return the rest, so cite path=${doc.path} instead]`] : []),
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

export type McpTool = {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
	run(ctx: Ctx, input: Input): Promise<string>;
};

export const TOOLS: McpTool[] = [
	{
		name: "katy_status",
		description: "Show which repos katy reaches, how many docs each holds, which repos it could not reach and why, and when the index was last refreshed.",
		inputSchema: { type: "object", properties: {}, additionalProperties: false },
		async run(ctx, input) {
			noOtherKeys(input, []);
			return statusText(await katyStatus(ctx));
		},
	},
	{
		name: "katy_search",
		description: "Search the kb docs of every reached repo by plain words. Returns the best docs, each with repo, quid, path, kind, name, gist and an excerpt. Use katy_read to open one.",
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
		name: "katy_read",
		description: "Read one doc whole by quid: front matter, body, and the docs it links to and from. Set repo only when told the quid is in several repos.",
		inputSchema: {
			type: "object",
			properties: {
				quid: { type: "string", description: "The doc's quid, as katy_search gave it." },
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
				instructions: "Read-only access to the kb docs of one nosedive hero. Search first, read what matters, and cite repo, quid and path.",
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
 * Serves katy's read tools over MCP on stdio
 *
 * Reads newline-delimited JSON-RPC from stdin and answers on stdout with katy_status, katy_search and katy_read, until stdin closes. Core's ctx.stdin() waits for end of input, so this reads process.stdin by line itself.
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
