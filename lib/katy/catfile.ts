import { spawn } from "node:child_process";
import { GIT_READ_TIMEOUT_MS, gitBin, gitDeadline, gitMissing, gitSpawnScope } from "./gitx.ts";

// One `git cat-file --batch` for many objects: a single process reads every blob a scan needs, where a `git show` each
// would fork once per file (the effort scan read about a thousand that way).

/** An object `cat-file --batch` found: its type and its bytes as UTF-8 text. */
export type Obj = { type: string; text: string };

/**
 * Reads `names` (`<rev>:<path>`, a sha, anything `cat-file` takes on one line) with one `git cat-file --batch` in `dir`.
 * Each name maps to its object, or null when git has none by that name. Null for the whole read when git fails (it
 * isn't a repo, or the deadline killed it): the caller must not take a failed read for missing objects.
 */
export function catFileBatch(dir: string, names: readonly string[]): Promise<Map<string, Obj | null> | null> {
	const want = [...new Set(names)].filter((n) => n && !/[\r\n]/.test(n));
	if (!want.length) return Promise.resolve(new Map());
	return new Promise((resolve) => {
		const child = spawn(gitBin(), ["-C", dir, "cat-file", "--batch"], { windowsHide: true, ...gitSpawnScope(), stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
		const chunks: Buffer[] = [];
		let settled = false;
		const done = (v: Map<string, Obj | null> | null) => {
			if (settled) return;
			settled = true;
			disarm();
			resolve(v);
		};
		// The scope's deadline, else GIT_READ_TIMEOUT_MS: a hung cat-file is killed, so it never holds a scan (or efforts) forever.
		const disarm = gitDeadline(child, () => done(null), GIT_READ_TIMEOUT_MS);
		child.stdout!.on("data", (c: Buffer) => chunks.push(c));
		child.on("error", (error) => {
			gitMissing(error);
			done(null);
		});
		child.on("close", (code) => done(code === 0 ? parseBatch(Buffer.concat(chunks), want) : null));
		child.stdin!.on("error", () => undefined); // a git that exits early closes its stdin; its exit code tells
		child.stdin!.end(want.map((n) => `${n}\n`).join(""));
	});
}

/** `cat-file --batch`'s answer, one entry per asked name in order: `<oid> <type> <size>\n<bytes>\n`, or `<name> missing\n`. Null when it doesn't parse. */
export function parseBatch(buf: Buffer, want: readonly string[]): Map<string, Obj | null> | null {
	const out = new Map<string, Obj | null>();
	let at = 0;
	for (const name of want) {
		const nl = buf.indexOf(0x0a, at);
		if (nl < 0) return null;
		const head = buf.toString("utf8", at, nl);
		at = nl + 1;
		const m = head.match(/^[0-9a-f]+ (\S+) (\d+)$/);
		if (!m) {
			// `<name> missing`, `<name> ambiguous`, or (for a name with a path) `dangling`/`notdir` and the like: no object.
			out.set(name, null);
			continue;
		}
		const size = Number(m[2]);
		if (at + size > buf.length) return null;
		out.set(name, { type: m[1]!, text: buf.toString("utf8", at, at + size) });
		at += size + 1;
	}
	return out;
}
