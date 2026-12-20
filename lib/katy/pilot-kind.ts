import { createHash } from "node:crypto";

// The pilot kind (katy-rpc 1.28.14): katy declares `pilot` (.nosedive/kinds/01a289cd-a98a-7659-900a-a683d3b76f6a.md)
// and finds pilots by it. A doc is katy's pilot the way nosedive core writes a canonical kind: the kind string stays
// bare (`kind: pilot`) and a scope pins the owner, `- <katy's cape id>: {canonical: true, version, schema}`, as
// `nosedive crud <id> --kind katy:pilot` writes it. Also read:
// - the literal `kind: katy:pilot` (how this kind was first written), the same, with no warning;
// - a bare `kind: pilot` with no canonical katy scope (a hero's own kind, from before katy declared one): deprecated,
//   warned of once per doc; a later katy drops that fallback (issue #273).
// A canonical scope whose `schema` digest isn't katy's current one is stale: still read, warned of, re-pinned by the
// same crud command.

/** Katy's cape id, the owner a canonical katy kind's scope names (`.nosedive/config.yaml`'s `id`). */
export const KATY_CAPE_ID = "01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1";

/** The pilot kind's schema, as its kind doc declares it (a test keeps the two the same). */
export const PILOT_SCHEMA = {
	type: "object",
	additionalProperties: false,
	required: ["git-name", "git-email"],
	properties: {
		"git-name": { type: "string", minLength: 1 },
		"git-email": { type: "string", minLength: 1 },
		pronouns: { type: "string", minLength: 1, maxLength: 40 },
		timezone: { description: "The pilot's IANA time zone, such as America/Toronto: their clock for katy's End of day and idle timer.", type: "string", minLength: 1 },
		cde: { description: "Their cloud dev environment's URL.", type: "string", pattern: "^https://" },
		handle: { description: "Their katy's handle in this hero, frozen on first use: 8 hex of sha256(\"<hero id>:<pilot doc id>\"), in katy's fallback work branches (nosedive/katy.<handle>/<feat-slug>).", type: "string", pattern: "^[0-9a-f]{8}$" },
		katy: { type: "object", additionalProperties: false, properties: { commands: { type: "object", additionalProperties: { type: "string", minLength: 1 } } } },
	},
} as const;

/** A schema's digest as nosedive core pins it in a canonical scope: sha256 of its key-sorted JSON, first 12 hex. */
export function schemaDigest(schema: unknown): string {
	const canonical = (value: unknown): string => {
		if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
		if (value !== null && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, each]) => `${JSON.stringify(key)}:${canonical(each)}`).join(",")}}`;
		return JSON.stringify(value);
	};
	return createHash("sha256").update(canonical(schema ?? null)).digest("hex").slice(0, 12);
}

/** The digest a canonical katy pilot scope pins today. */
export const PILOT_SCHEMA_DIGEST = schemaDigest(PILOT_SCHEMA);

/** A doc's front matter (between its `---` lines), or null when it has none. */
export function frontMatter(text: string): string | null {
	return /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? null;
}

/** The fields of the `scopes:` entry front matter `head` has for `owner`, or null when it has none. */
export function scopeOf(head: string, owner: string): Record<string, string> | null {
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
		const entry = new RegExp(`["']?${owner}["']?\\s*:\\s*\\{([^{}]*)\\}`).exec(inline)?.[1];
		return entry === undefined ? null : pairs(entry);
	}
	const block = /^scopes:[ \t]*\r?\n((?:[ \t]+.*(?:\r?\n|$))*)/m.exec(head)?.[1];
	if (!block) return null;
	const lines = block.split(/\r?\n/);
	const start = lines.findIndex((line) => new RegExp(`^\\s*-\\s+["']?${owner}["']?:\\s*(\\{.*\\})?\\s*$`).test(line));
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

/**
 * How a doc's front matter is a pilot doc, or `none`:
 * - `canonical`: `kind: pilot` with katy's canonical scope (`stale` when its schema digest isn't katy's current one);
 * - `literal`: `kind: katy:pilot`, as this kind was first written;
 * - `bare`: `kind: pilot` with no canonical katy scope, a hero's own kind (deprecated).
 */
export type PilotForm = { form: "canonical"; stale: string | null } | { form: "literal" } | { form: "bare" } | { form: "none" };
export function pilotForm(head: string | null | undefined): PilotForm {
	if (!head) return { form: "none" };
	if (/^kind:\s*["']?katy:pilot["']?\s*$/m.test(head)) return { form: "literal" };
	if (!/^kind:\s*["']?pilot["']?\s*$/m.test(head)) return { form: "none" };
	const scope = scopeOf(head, KATY_CAPE_ID);
	if (!scope || scope.canonical !== "true") return { form: "bare" };
	return { form: "canonical", stale: scope.schema && scope.schema !== PILOT_SCHEMA_DIGEST ? scope.schema : null };
}

/** Whether a doc's front matter is a pilot's, in any form katy reads. */
export function isPilotDoc(head: string | null | undefined): head is string {
	return pilotForm(head).form !== "none";
}

/** Whether a pilot doc is a hero's own bare `kind: pilot`, with no canonical katy scope (deprecated). */
export function isBarePilotDoc(head: string | null | undefined): boolean {
	return pilotForm(head).form === "bare";
}

/**
 * Where katy warns of a pilot doc that is a hero's own bare `kind: pilot`, or pins a stale katy schema: stderr, once
 * per doc (by its id, else its path) per process, however often it is read. `warn` is swappable for tests.
 */
export const barePilot = { warned: new Set<string>(), warn: (line: string) => void process.stderr.write(`${line}\n`) };

// The id and path come from a committed doc: control characters are dropped before they reach a terminal.
const plain = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");

/** What katy says of a pilot doc of a hero's own bare `kind: pilot`, and how to fix it. */
export function barePilotMessage(path: string, id?: string): string {
	return `katy: pilot doc ${plain(path)} is of the hero's own kind pilot, which is deprecated: make it katy's (nosedive crud ${plain(id || path)} --kind katy:pilot; a later katy drops the fallback)`;
}

/** What katy says of a pilot doc whose katy scope pins a schema other than katy's current one, and how to re-pin it. */
export function stalePilotMessage(path: string, pinned: string, id?: string): string {
	return `katy: pilot doc ${plain(path)} pins katy's pilot schema ${plain(pinned)}, not the current ${PILOT_SCHEMA_DIGEST}: re-pin it (nosedive crud ${plain(id || path)} --kind katy:pilot)`;
}

/** Warns, once per doc, when the pilot doc at `path` (front matter `head`) is bare or pins a stale schema. */
export function warnBarePilot(head: string, path: string): void {
	const form = pilotForm(head);
	if (form.form !== "bare" && !(form.form === "canonical" && form.stale)) return;
	const id = /^id:\s*["']?([^"'\s]+)/m.exec(head)?.[1];
	const key = id || path;
	if (barePilot.warned.has(key)) return;
	barePilot.warned.add(key);
	barePilot.warn(form.form === "bare" ? barePilotMessage(path, id) : stalePilotMessage(path, (form as { stale: string }).stale, id));
}
