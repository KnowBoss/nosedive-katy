// The pilot kind (katy-rpc 1.28.14): katy declares `katy:pilot` (.nosedive/kinds/01a289cd-a98a-7659-900a-a683d3b76f6a.md)
// and finds pilots by it. A doc still of a hero's own bare `kind: pilot` is read the same, and warned of once per doc;
// a later katy drops that fallback once heroes have re-kinded their pilot docs (`nosedive crud <id> --kind katy:pilot`).

/** A pilot doc's kind line: `katy:pilot`, or the deprecated bare `pilot`. */
export const PILOT_KIND = /^kind:\s*(?:katy:)?pilot\s*$/m;
/** The deprecated bare `kind: pilot`, a hero's own kind from before katy declared `katy:pilot`. */
const BARE_PILOT_KIND = /^kind:\s*pilot\s*$/m;

/** A doc's front matter (between its `---` lines), or null when it has none. */
export function frontMatter(text: string): string | null {
	return /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? null;
}

/** Whether a doc's front matter is a pilot's: `katy:pilot`, or the deprecated bare `pilot`. */
export function isPilotDoc(head: string | null | undefined): head is string {
	return Boolean(head && PILOT_KIND.test(head));
}

/** Whether a pilot doc's front matter has the deprecated bare `kind: pilot`. */
export function isBarePilotDoc(head: string | null | undefined): boolean {
	return Boolean(head && BARE_PILOT_KIND.test(head));
}

/**
 * Where katy warns of a pilot doc still of the bare `kind: pilot`: stderr, once per doc (by its id, else its path) per
 * process, however often it is read. `warn` is swappable for tests.
 */
export const barePilot = { warned: new Set<string>(), warn: (line: string) => void process.stderr.write(`${line}\n`) };

/** What katy says of a pilot doc still of the bare `kind: pilot`, and how to fix it. */
export function barePilotMessage(path: string, id?: string): string {
	// The id and path come from a committed doc: control characters are dropped before they reach a terminal.
	const plain = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
	return `katy: pilot doc ${plain(path)} is of kind pilot, which is deprecated: re-kind it katy:pilot (nosedive crud ${plain(id || path)} --kind katy:pilot; a later katy drops the fallback)`;
}

/** Warns, once per doc, when the pilot doc at `path` (front matter `head`) is still of the bare `kind: pilot`. */
export function warnBarePilot(head: string, path: string): void {
	if (!isBarePilotDoc(head)) return;
	const id = /^id:\s*["']?([^"'\s]+)/m.exec(head)?.[1];
	const key = id || path;
	if (barePilot.warned.has(key)) return;
	barePilot.warned.add(key);
	barePilot.warn(barePilotMessage(path, id));
}
