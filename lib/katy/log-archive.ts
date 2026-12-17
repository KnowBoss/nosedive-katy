import { closeSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, unlinkSync, writeSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { KatyEvent } from "./channel.ts";
import { renameBusySync } from "./busy-rename.ts";

/**
 * Katy's log archive (lib/katy/rotate.ts rotates into it): dated segments of whole closed threads moved out of the live
 * log, beside it in `<katy dir>/archive/`, and an index of which thread went where. Local to the machine, as the brain's
 * archives are: the state ref keeps the whole conversation, archived threads included. This file only reads and writes
 * the archive's files; it imports nothing of the channel's at run time, so the channel can read it too.
 *
 * - A segment, `log-<day>.jsonl` (`-2`, `-3` for a second one that day), holds the moved events as the exact lines they
 *   were. It is created exclusively, never overwritten or appended to, and read back byte for byte before the live log
 *   is rewritten.
 * - The index, `log-index.json`, maps each archived thread to its segment and its last event's time (`last`), and says
 *   when the log last rotated (`rotatedAt`) and how many threads that moved (`rotated`). Written whole (a temp file
 *   renamed over it), under the log's lock.
 * - Durable before the live log changes: the segment and the index are each fsynced, and the archive's folder after
 *   them (`syncDir`), so a crash after the live log's rewrite never finds the moved lines missing from the archive.
 */
export const ARCHIVE_DIR = "archive";
export const LOG_INDEX = "log-index.json";
/** How many segments one day may have before rotation gives up. */
const SEGMENTS_A_DAY = 1000;
const SEGMENT = /^log-\d{4}-\d{2}-\d{2}(?:-\d+)?\.jsonl$/;

export type ArchivedThread = { segment: string; last: string };
export type LogIndex = { threads: Record<string, ArchivedThread>; rotatedAt?: string; rotated?: number };

/** The archive's folder, in katy's folder (`channel.dir`). */
export const archiveDirOf = (katyDir: string) => join(katyDir, ARCHIVE_DIR);

/** A segment's file name: the day, and from the second one that day on, a counter. */
export const segmentName = (day: string, n = 1) => `log-${day}${n > 1 ? `-${n}` : ""}.jsonl`;

/** The corrupt index text each file was last warned of, so a clock that reads the index every tick warns once. */
const warnedIndex = new Map<string, string>();

/**
 * The index, empty when there is none or it can't be read as one. One that isn't a JSON object is warned of on stderr
 * (`warn`), once per file and content, naming the file, so a damaged index is seen, not silently emptied.
 */
export function readLogIndex(katyDir: string, warn: (line: string) => void = (line) => process.stderr.write(`${line}\n`)): LogIndex {
	const file = join(archiveDirOf(katyDir), LOG_INDEX);
	let text: string;
	try {
		text = readFileSync(file, "utf8");
	} catch {
		return { threads: {} };
	}
	try {
		const value = JSON.parse(text) as Partial<LogIndex>;
		if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not an object");
		const threads: Record<string, ArchivedThread> = {};
		for (const [id, entry] of Object.entries(value?.threads ?? {})) {
			if (entry && typeof entry.segment === "string" && SEGMENT.test(entry.segment) && typeof entry.last === "string") threads[id] = { segment: entry.segment, last: entry.last };
		}
		return { threads, ...(typeof value?.rotatedAt === "string" ? { rotatedAt: value.rotatedAt } : {}), ...(Number.isInteger(value?.rotated) ? { rotated: value.rotated } : {}) };
	} catch {
		if (warnedIndex.get(file) !== text) {
			warnedIndex.set(file, text);
			warn(`katy: the log archive's index ${file} isn't a JSON object: read as empty, so katy finds no archived thread by id (the segments are untouched)`);
		}
		return { threads: {} };
	}
}

/** Writes `bytes` to `path` with `flag` ("wx": a new file only), fsynced before it is closed. */
function writeSynced(path: string, bytes: Buffer, flag: string): void {
	const fd = openSync(path, flag, 0o600);
	try {
		for (let at = 0; at < bytes.length;) at += writeSync(fd, bytes, at, bytes.length - at);
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
}

/**
 * Fsyncs a folder, so the names created or renamed in it last through a crash. Windows can't open a folder to sync it
 * (EPERM, EISDIR): there NTFS's own journal keeps the rename, and this does nothing.
 */
export function syncDir(dir: string): void {
	let fd: number;
	try {
		fd = openSync(dir, "r");
	} catch (error) {
		if (process.platform === "win32") return;
		throw error;
	}
	try {
		fsyncSync(fd);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException)?.code;
		if (!(process.platform === "win32" || code === "EINVAL" || code === "EISDIR" || code === "EPERM")) throw error;
	} finally {
		closeSync(fd);
	}
}

/** Writes the index whole: a temp file, fsynced, renamed over it; then the folder is fsynced. */
export function writeLogIndex(katyDir: string, index: LogIndex): void {
	const dir = archiveDirOf(katyDir);
	mkdirSync(dir, { recursive: true });
	const file = join(dir, LOG_INDEX);
	const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
	try {
		writeSynced(temp, Buffer.from(`${JSON.stringify(index)}\n`, "utf8"), "wx");
		renameBusySync(temp, file);
	} catch (error) {
		try {
			unlinkSync(temp);
		} catch { /* gone already */ }
		throw error;
	}
	syncDir(dir);
}

/** Where an archived thread went, or undefined when it isn't archived. */
export function archivedThread(katyDir: string, thread: string): ArchivedThread | undefined {
	const { threads } = readLogIndex(katyDir);
	return Object.hasOwn(threads, thread) ? threads[thread] : undefined;
}

/** The index without `threads`: they are live again. Writes nothing when none of them is in it. */
export function forgetArchived(katyDir: string, threads: readonly string[]): void {
	const index = readLogIndex(katyDir);
	const gone = threads.filter((thread) => Object.hasOwn(index.threads, thread));
	if (!gone.length) return;
	for (const thread of gone) delete index.threads[thread];
	writeLogIndex(katyDir, index);
}

/**
 * Writes `text` as a new segment for `day`: each name created exclusively (`-2`, `-3` after a taken one), never
 * overwritten, fsynced, then read back, and the folder fsynced. Answers its file name only once it holds `text` byte for
 * byte; throws otherwise.
 */
export function writeSegment(katyDir: string, text: string, day: string): string {
	const dir = archiveDirOf(katyDir);
	mkdirSync(dir, { recursive: true });
	const bytes = Buffer.from(text, "utf8");
	for (let n = 1; n <= SEGMENTS_A_DAY; n++) {
		const name = segmentName(day, n);
		const path = join(dir, name);
		try {
			writeSynced(path, bytes, "wx");
		} catch (error) {
			if ((error as NodeJS.ErrnoException)?.code === "EEXIST") continue;
			throw error;
		}
		if (!readFileSync(path).equals(bytes)) throw new Error(`the log archive ${name} doesn't match what was moved, byte for byte: the live log is left as it is`);
		syncDir(dir);
		return name;
	}
	throw new Error(`${SEGMENTS_A_DAY} log archives today already`);
}

/**
 * A segment's events, oldest first; [] for a name that isn't a segment's, or a segment that is gone. A line that isn't
 * JSON was never written so (segments are written whole and read back): it is skipped, with a warning on stderr
 * (`warn`) naming the segment and its lines, so a damaged archive is seen, not silently thinned.
 */
export function readSegment(katyDir: string, name: string, warn: (line: string) => void = (line) => process.stderr.write(`${line}\n`)): KatyEvent[] {
	if (!SEGMENT.test(name)) return [];
	let text: string;
	try {
		text = readFileSync(join(archiveDirOf(katyDir), name), "utf8");
	} catch {
		return [];
	}
	const out: KatyEvent[] = [];
	const bad: number[] = [];
	text.split("\n").forEach((line, at) => {
		if (!line) return;
		try {
			out.push(JSON.parse(line) as KatyEvent);
		} catch {
			bad.push(at + 1);
		}
	});
	if (bad.length) warn(`katy: the log archive ${name} has ${bad.length} line${bad.length === 1 ? "" : "s"} that ${bad.length === 1 ? "isn't" : "aren't"} JSON (line ${bad.slice(0, 5).join(", ")}${bad.length > 5 ? ", …" : ""}): skipped`);
	return out;
}

/** Every event the archive holds for the threads its index names, oldest segment first (a state save keeps them all). */
export function archivedLog(katyDir: string): KatyEvent[] {
	const named = new Set(Object.values(readLogIndex(katyDir).threads).map((entry) => entry.segment));
	return [...named].sort(bySegment).flatMap((segment) => readSegment(katyDir, segment));
}

/** The segments there are, oldest first, with their sizes. */
export function listSegments(katyDir: string): { segment: string; bytes: number }[] {
	let names: string[];
	try {
		names = readdirSync(archiveDirOf(katyDir));
	} catch {
		return [];
	}
	return names.filter((name) => SEGMENT.test(name)).sort(bySegment).map((segment) => ({ segment, bytes: statSync(join(archiveDirOf(katyDir), segment)).size }));
}

/** Segments by day, then by their counter. */
function bySegment(a: string, b: string): number {
	const key = (name: string) => {
		const [, day, n] = /^log-(\d{4}-\d{2}-\d{2})(?:-(\d+))?\.jsonl$/.exec(name) ?? [];
		return [day ?? "", Number(n ?? 1)] as const;
	};
	const [da, na] = key(a);
	const [db, nb] = key(b);
	return da < db ? -1 : da > db ? 1 : na - nb;
}
