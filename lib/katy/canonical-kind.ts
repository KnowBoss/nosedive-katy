import { createHash } from "node:crypto";

// A cape's kind as nosedive core writes it canonically (`nosedive crud <id> --kind katy:<kind>`): the kind string stays
// bare (`kind: effort`) and a scope pins the owner, `- <katy's cape id>: {canonical: true, version, schema}`, where
// `version` is the katy commit that last changed the kind's schema and `schema` that schema's digest. One reader and
// one writer for every katy kind (effort roots here; the pilot kind can take the same), so each kind module keeps only
// its own name, pin and messages. A line parser: katy has no YAML library.

/** Katy's cape id, the owner a canonical katy kind's scope names (`.nosedive/config.yaml`'s `id`). */
export const KATY_CAPE_ID = "01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1";

/** A schema's digest as nosedive core pins it in a canonical scope: sha256 of its key-sorted JSON, first 12 hex. */
export function schemaDigest(schema: unknown): string {
	const canonical = (value: unknown): string => {
		if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
		if (value !== null && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, each]) => `${JSON.stringify(key)}:${canonical(each)}`).join(",")}}`;
		return JSON.stringify(value);
	};
	return createHash("sha256").update(canonical(schema ?? null)).digest("hex").slice(0, 12);
}

/** `text` as a regex source matching it literally. */
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The keys of the `scopes:` entries front matter `head` has (owners' and repos' ids), in order: block or flow form. */
export function scopeKeys(head: string): string[] {
	const inline = /^scopes:[ \t]*(\[.*\])[ \t]*$/m.exec(head)?.[1];
	if (inline) return [...inline.matchAll(/[[{,]\s*["']?([^"'\s:{},[\]]+)["']?\s*:\s*\{/g)].map((m) => m[1]!);
	const block = /^scopes:[ \t]*\r?\n((?:[ \t]+.*(?:\r?\n|$))*)/m.exec(head)?.[1] ?? "";
	return [...block.matchAll(/^\s*-\s+["']?([^"'\s:{}]+)["']?:/gm)].map((m) => m[1]!);
}

/** The fields of the `scopes:` entry front matter `head` has for `owner`, or null when it has none. */
export function scopeOf(head: string, owner: string): Record<string, string> | null {
	const key = literal(owner);
	const pairs = (flow: string) => {
		const fields: Record<string, string> = {};
		for (const pair of flow.split(",")) {
			const m = /^\s*["']?([\w-]+)["']?\s*:\s*["']?([^"']*?)["']?\s*$/.exec(pair);
			if (m) fields[m[1]!] = m[2]!;
		}
		return fields;
	};
	// The flow sequence, `scopes: [{<owner>: {canonical: true, version: …, schema: …}}]`, on the `scopes:` line.
	const inline = /^scopes:[ \t]*(\[.*\])[ \t]*$/m.exec(head)?.[1];
	if (inline) {
		const entry = new RegExp(`["']?${key}["']?\\s*:\\s*\\{([^{}]*)\\}`).exec(inline)?.[1];
		return entry === undefined ? null : pairs(entry);
	}
	const block = /^scopes:[ \t]*\r?\n((?:[ \t]+.*(?:\r?\n|$))*)/m.exec(head)?.[1];
	if (!block) return null;
	const lines = block.split(/\r?\n/);
	const start = lines.findIndex((line) => new RegExp(`^\\s*-\\s+["']?${key}["']?:\\s*(\\{.*\\})?\\s*$`).test(line));
	if (start < 0) return null;
	// The flow mapping, `- <owner>: {canonical: true, version: …, schema: …}`.
	const flow = /\{(.*)\}/.exec(lines[start]!)?.[1];
	const fields: Record<string, string> = flow ? pairs(flow) : {};
	const indent = /^(\s*)/.exec(lines[start]!)![1]!.length;
	for (const line of lines.slice(start + 1)) {
		if (!line.trim()) continue;
		const lead = /^(\s*)/.exec(line)![1]!.length;
		if (lead <= indent || /^\s*-\s/.test(line)) break;
		const m = /^\s*([\w-]+)\s*:\s*["']?([^"']*?)["']?\s*$/.exec(line);
		if (m) fields[m[1]!] = m[2]!;
	}
	return fields;
}

/** What a katy kind is pinned to: the katy commit that last changed its schema, and that schema's digest. */
export type KindPin = { version: string; schema: string };

/** A katy kind: its bare name, its current pin, and the literal kind strings read as katy's too (`katy:<name>` when not given). */
export type KatyKind = { name: string; pin: KindPin; literal?: readonly string[] };

/**
 * How a doc's front matter `head` is of katy kind `kind`, or `none`:
 * - `canonical`: the bare `kind: <name>` with katy's canonical scope (`stale`: the schema digest it pins, when that isn't
 *   the kind's current one; a scope with no digest isn't stale);
 * - `literal`: one of the kind's literal strings (`kind: katy:<name>`), the older way it was written;
 * - `foreign`: the bare `kind: <name>` with another owner's canonical scope (`owner`): that cape's kind, never katy's to
 *   re-kind;
 * - `bare`: the bare `kind: <name>` with no canonical scope at all, a hero's own kind read as katy's.
 */
export type KindForm = { form: "canonical"; stale: string | null } | { form: "literal"; kind: string } | { form: "foreign"; owner: string } | { form: "bare" } | { form: "none" };
export function kindForm(head: string | null | undefined, kind: KatyKind): KindForm {
	if (!head) return { form: "none" };
	const named = /^kind:\s*["']?([^"'\s]+)["']?\s*$/m.exec(head)?.[1];
	if (!named) return { form: "none" };
	if ((kind.literal ?? [`katy:${kind.name}`]).includes(named)) return { form: "literal", kind: named };
	if (named !== kind.name) return { form: "none" };
	const scope = scopeOf(head, KATY_CAPE_ID);
	if (scope?.canonical === "true") return { form: "canonical", stale: scope.schema && scope.schema !== kind.pin.schema ? scope.schema : null };
	const owner = scopeKeys(head).find((key) => key !== KATY_CAPE_ID && scopeOf(head, key)?.canonical === "true");
	return owner ? { form: "foreign", owner } : { form: "bare" };
}

/**
 * The front matter lines (after `gist:`, before `meta:`, as crud writes them) that make a doc of the bare `kind: <name>`
 * katy's, pinned to `pin`.
 */
export function canonicalScope(pin: KindPin): string {
	return `scopes:\n  - ${KATY_CAPE_ID}:\n      canonical: true\n      version: ${pin.version}\n      schema: ${pin.schema}\n`;
}

/** A doc id as core mints it (a uuid), safe to print bare in a command. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `s` as one POSIX shell word: single-quoted, any single quote in it closed, escaped and reopened. */
export const shellWord = (s: string) => (/^[\w./@:-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/**
 * The fix for a doc of katy kind `name` that isn't in its current canonical form, as a command to paste: core's crud
 * re-kinds and re-pins it. `ref` comes from a committed doc (its id, else its path), so anything but a uuid is printed as
 * one quoted shell word, control characters dropped: pasting the fix never runs more than crud.
 */
export const rekindFix = (ref: string, name: string) => `nosedive crud ${UUID.test(ref) ? ref : shellWord(plain(ref))} --kind katy:${name}`;

/** A committed doc's id or path, fit for a terminal: control characters dropped. */
export const plain = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");

/** A doc's `id:`, from its front matter, or undefined. */
export const idOf = (head: string) => /^id:\s*["']?([^"'\s]+)/m.exec(head)?.[1];
