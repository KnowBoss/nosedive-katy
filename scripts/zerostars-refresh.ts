#!/usr/bin/env node
import { createHash } from "node:crypto";
import { realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Regenerates lib/katy/zerostars-list.ts, katy's vendored list of Dan Stace's zerostars, from https://zerostar.io, for a
 * maintainer to run and commit by hand (Dan Stace, 2026-12-09: "Vendor it in katy"). Katy never runs it: at runtime
 * the list is the file, and it only changes through a reviewed PR. It reads the index for same-origin zerostar links,
 * then each doc's frontmatter `name` and `gist`, and writes one `- [<name>](<id>): <gist>` line each, sorted by id. No
 * redirects, a timeout per request and one deadline overall, byte caps, and a whitelist: a doc it can't take fails the run.
 *
 *     node scripts/zerostars-refresh.ts        # writes lib/katy/zerostars-list.ts
 *     node scripts/zerostars-refresh.ts --check  # prints the list and exits 1 if the file differs
 */
export const ZEROSTAR_ORIGIN = "https://zerostar.io";

/** Limits: a fetch that runs past them fails the run, and the vendored file stays as it is. */
export const LIMITS = { timeoutMs: 5000, deadlineMs: 15000, docBytes: 64 * 1024, totalBytes: 512 * 1024, docs: 64, field: 300 };

/** Tests point the fetch at a local stub (CI has no network). */
let origin = ZEROSTAR_ORIGIN;
export function setZerostarOriginForTests(value: string): void {
	origin = value;
}

const ZEROSTAR_ID = /^00000000-0000-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type Zerostar = { id: string; name: string; gist: string; url: string };
export type ZerostarSnapshot = {
	at: string;
	origin: string;
	/** The list, one `- [<name>](<id>): <gist>` line each, sorted by id: what the script writes into zerostars-list.ts. */
	text: string;
	zerostars: Zerostar[];
	digest: string;
};

/** A field as written, kept to one line: control, format and invisible characters out, whitespace collapsed, capped by code point. */
function oneLine(raw: string): string {
	const line = raw.replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim();
	return Array.from(line).slice(0, LIMITS.field).join("");
}

/**
 * What a field may hold, as a whitelist checked on its NFKC form (and a field must already be in that form, so no
 * fullwidth or compatibility lookalikes): a name is plain ASCII (`a-z`, digits, `.`, `_`, `-`; no lookalike letters from
 * other scripts); a gist is letters, combining marks, digits, spaces and plain prose punctuation. Anything else refuses
 * the doc (the run fails; the vendored file stays as it is), never rewritten: link, code, tag and emphasis syntax
 * (`[ ] ( ) < > \` # * ~ |`), `&` (so no HTML entities), a backslash (so no YAML escape kept literally), lookalike brackets
 * and arrows (`›››`, `❯❯❯`, fullwidth brackets), the word `zerostars` (so nothing can fake the block's delimiters) and bare
 * URLs.
 */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const GIST = /^[\p{L}\p{M}\p{N} .,:;'"!?\-\/%+=’‘“”–—…]*$/u;
const URLISH = /\b(?:https?|ftp|file|mailto):|\bwww\.|\b[a-z0-9-]+\.(?:com|io|net|org|dev|ai|app|co|me|sh|xyz|example)\b/i;
function acceptable(name: string, gist: string): boolean {
	const fields = [name, gist];
	if (fields.some((f) => f !== f.normalize("NFKC") || /zerostars/i.test(f) || URLISH.test(f))) return false;
	return NAME.test(name) && GIST.test(gist);
}

/** A frontmatter value (`key: value`, quotes off), else null. */
function front(md: string, key: string): string | null {
	const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md)?.[1] ?? "";
	const value = new RegExp(`^${key}:\\s*(.+)$`, "m").exec(fm)?.[1]?.trim();
	return value ? value.replace(/^["']|["']$/g, "") : null;
}

/** One zerostar from its .md: its frontmatter `name` and `gist` as written (one line each); null without a name or with another id. */
export function zerostarOf(id: string, md: string, url: string): Zerostar | null {
	const name = oneLine(front(md, "name") ?? "");
	const own = front(md, "id");
	const gist = oneLine(front(md, "gist") ?? "");
	if (!name || !acceptable(name, gist) || (own !== null && own !== id)) return null;
	return { id, name, gist, url };
}

/** The list as text: one `- [<name>](<id>): <gist>` line each, sorted by id (plain string order). */
export function listText(zerostars: Zerostar[]): string {
	const sorted = [...zerostars].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	return sorted.map((z) => `- [${z.name}](${z.id}): ${z.gist}`).join("\n");
}

const digestOf = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** A GET on the origin: no redirects followed, a timeout, a byte cap; the body as text, else it throws. */
async function get(url: string, cap: number, deadline: AbortSignal): Promise<string> {
	const response = await fetch(url, { redirect: "manual", signal: AbortSignal.any([AbortSignal.timeout(LIMITS.timeoutMs), deadline]), headers: { accept: "text/html,text/markdown,text/plain" } });
	if (response.status !== 200) throw new Error(`${url}: HTTP ${response.status}${response.status >= 300 && response.status < 400 ? " (redirects aren't followed)" : ""}`);
	const declared = Number(response.headers.get("content-length") ?? "0");
	if (declared > cap) throw new Error(`${url}: ${declared} bytes, over the cap of ${cap}`);
	const reader = response.body?.getReader();
	if (!reader) return "";
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > cap) {
			await reader.cancel();
			throw new Error(`${url}: over the cap of ${cap} bytes`);
		}
		chunks.push(value);
	}
	return Buffer.concat(chunks).toString("utf8");
}

/** Fetches the snapshot now: the index for zerostar ids, then each doc. Throws on anything off. */
export async function fetchSnapshot(now = new Date()): Promise<ZerostarSnapshot> {
	const base = origin;
	// One deadline for the whole fetch, so a slow origin can't hold the run up request after request.
	const deadline = AbortSignal.timeout(LIMITS.deadlineMs);
	const index = await get(`${base}/`, LIMITS.docBytes, deadline);
	// Only links on this origin (relative `kb/<id>.html` or `/kb/<id>.md`), and only zerostar ids; anything else is ignored.
	const ids = [...new Set([...index.matchAll(/href=["'](?:\.\/|\/)?kb\/(00000000-0000-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(?:html|md)["']/g)].map((m) => m[1]!))].filter((id) => ZEROSTAR_ID.test(id));
	// More than katy takes is refused, never cut short: a partial list would sign as the whole one.
	if (ids.length > LIMITS.docs) throw new Error(`${base}/ lists ${ids.length} zerostars, over the ${LIMITS.docs} katy takes`);
	if (!ids.length) throw new Error(`${base}/ lists no zerostars`);
	let total = 0;
	const zerostars: Zerostar[] = [];
	for (const id of ids) {
		const url = `${base}/kb/${id}.md`;
		const md = await get(url, LIMITS.docBytes, deadline);
		total += Buffer.byteLength(md);
		if (total > LIMITS.totalBytes) throw new Error(`the zerostars are over the total cap of ${LIMITS.totalBytes} bytes`);
		// Any doc katy can't take (no name, another id, unsafe text, a challenge page) fails the whole fetch: never a partial list.
		const one = zerostarOf(id, md, url);
		if (!one) throw new Error(`${url} isn't a zerostar katy can take (a name and gist as plain text, its own id)`);
		zerostars.push(one);
	}
	const text = listText(zerostars);
	return { at: now.toISOString(), origin: base, text, zerostars, digest: digestOf(text) };
}


/** Where the vendored list lives in katy. */
export const VENDORED = join(dirname(fileURLToPath(import.meta.url)), "..", "lib", "katy", "zerostars-list.ts");

/** The module katy imports: the header and the list as a template literal (the whitelist keeps backticks and `$` out). */
export function moduleText(list: string): string {
	return `// Dan Stace's zerostars, vendored in katy ("Vendor it in katy", 2026-12-09): one \`- [<name>](<id>): <gist>\` line each,\n// sorted by id. Generated by scripts/zerostars-refresh.ts from https://zerostar.io; changed only through a reviewed PR.\n// It is a module, not a file katy reads, so it ships inside the cape's build.\nexport const ZEROSTARS = \`${list}\`;\n`;
}

/**
 * Whether this module is the script node was asked to run: `argv1` (node's `process.argv[1]`) resolved through symlinks
 * against this file, so a path with spaces or a symlinked checkout runs it (comparing URLs missed both, and `--check`
 * then exited 0 without checking anything).
 */
export function invokedDirectly(argv1: string | undefined, moduleUrl = import.meta.url): boolean {
	if (!argv1) return false;
	try {
		return realpathSync(argv1) === realpathSync(fileURLToPath(moduleUrl));
	} catch {
		return false;
	}
}

if (invokedDirectly(process.argv[1])) {
	const snapshot = await fetchSnapshot();
	const text = moduleText(snapshot.text);
	if (process.argv.includes("--check")) {
		const { readFileSync } = await import("node:fs");
		process.stdout.write(text);
		process.exit(readFileSync(VENDORED, "utf8") === text ? 0 : 1);
	}
	writeFileSync(VENDORED, text);
	process.stdout.write(`wrote ${VENDORED} (${snapshot.zerostars.length} zerostars, digest ${createHash("sha256").update(snapshot.text).digest("hex").slice(0, 16)})\n`);
}
