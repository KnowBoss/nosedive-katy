import { renameSync } from "node:fs";
import { rename } from "node:fs/promises";

/**
 * Renaming a temp file over a state file (katy's claim, its log, the roster's files) is how katy writes them whole. On
 * Windows that rename fails with EPERM, EACCES or EBUSY while any other process holds the target open without delete
 * sharing, which Node's own `readFile` does: brij and every katy command read the claim often, so a busy moment can
 * last a while. These retry such a rename with a growing, jittered pause until `windowMs` (5 s) has passed, then fail
 * with an error that says the file stayed busy, keeping the code. Elsewhere EPERM and EACCES are real permission
 * errors, so only EBUSY is retried. Any other error fails at once.
 */
export const BUSY_CODES: ReadonlySet<string> = new Set(["EPERM", "EACCES", "EBUSY"]);
/** The codes retried off Windows, where EPERM and EACCES mean the rename is not allowed. */
export const POSIX_BUSY_CODES: ReadonlySet<string> = new Set(["EBUSY"]);
export const BUSY_RENAME_MS = 5_000;

export type BusyRenameOptions = {
	/** The rename to try; tests inject one that fails. */
	rename?: (from: string, to: string) => Promise<void>;
	windowMs?: number;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
	random?: () => number;
	/** The platform whose busy codes apply (`process.platform`); tests inject one. */
	platform?: NodeJS.Platform;
};

export type BusyRenameSyncOptions = Omit<BusyRenameOptions, "rename" | "sleep"> & {
	rename?: (from: string, to: string) => void;
	sleep?: (ms: number) => void;
};

/** The codes a rename is retried on, on `platform`. */
export const busyCodes = (platform: NodeJS.Platform = process.platform): ReadonlySet<string> => (platform === "win32" ? BUSY_CODES : POSIX_BUSY_CODES);

function busy(error: unknown, platform: NodeJS.Platform): boolean {
	const code = (error as NodeJS.ErrnoException)?.code;
	return Boolean(code && busyCodes(platform).has(code));
}

/** The pause before try `attempt + 1`: 20 ms more each time up to 250 ms, jittered by ±50% so racing writers drift apart. */
function pause(attempt: number, random: () => number): number {
	return Math.round(Math.min(250, 20 * attempt) * (0.5 + random()));
}

function stayedBusy(to: string, windowMs: number, attempts: number, error: unknown, platform: NodeJS.Platform): Error {
	const cause = error as NodeJS.ErrnoException;
	const why = platform === "win32" ? "; another process holds it open" : "";
	return Object.assign(new Error(`${to} stayed busy for ${windowMs / 1000} s (${attempts} tries${why}): ${cause.message}`, { cause }), { code: cause.code, path: cause.path, syscall: cause.syscall });
}

export async function renameBusy(from: string, to: string, options: BusyRenameOptions = {}): Promise<void> {
	const { rename: tryRename = rename, windowMs = BUSY_RENAME_MS, now = Date.now, random = Math.random, platform = process.platform } = options;
	const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	const deadline = now() + windowMs;
	for (let attempt = 1; ; attempt++) {
		try {
			return await tryRename(from, to);
		} catch (error) {
			if (!busy(error, platform)) throw error;
			const left = deadline - now();
			if (left <= 0) throw stayedBusy(to, windowMs, attempt, error, platform);
			await sleep(Math.min(left, pause(attempt, random)));
		}
	}
}

/** `renameBusy` for the synchronous writers: the pause blocks the thread, which only happens while the file is busy. */
export function renameBusySync(from: string, to: string, options: BusyRenameSyncOptions = {}): void {
	const { rename: tryRename = renameSync, windowMs = BUSY_RENAME_MS, now = Date.now, random = Math.random, platform = process.platform } = options;
	const sleep = options.sleep ?? ((ms: number) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms));
	const deadline = now() + windowMs;
	for (let attempt = 1; ; attempt++) {
		try {
			return tryRename(from, to);
		} catch (error) {
			if (!busy(error, platform)) throw error;
			const left = deadline - now();
			if (left <= 0) throw stayedBusy(to, windowMs, attempt, error, platform);
			sleep(Math.min(left, pause(attempt, random)));
		}
	}
}
