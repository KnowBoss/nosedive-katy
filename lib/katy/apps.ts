import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The apps the pilot can talk to katy through, running now: any app that keeps its own folder in the hero's
 * `.nosedive/local/` and says it is up there in `serve.json` (`{pid, port, since}`), as brij does in
 * `.nosedive/local/brij/serve.json`. A pid that is gone is a stale file, not an app. Katy in hook mode needs one.
 */
export type RunningApp = { name: string; pid: number; port: number | null; since: string | null; url: string | null };

/** The app katy names when none runs: how the pilot starts it. */
export const DEFAULT_APP = "brij";
export const START_HINT = "Start brij with `nosedive brij:serve` (it keeps running until the pilot stops it), then connect in hook mode again; until then katy talks in the agent session (chat mode).";

export function processAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		// EPERM: the process exists but is someone else's.
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

export function runningApps(localDir: string): RunningApp[] {
	let names: string[];
	try {
		names = readdirSync(localDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
	} catch {
		return [];
	}
	const out: RunningApp[] = [];
	for (const name of names) {
		const file = join(localDir, name, "serve.json");
		if (!existsSync(file)) continue;
		let serve: { pid?: unknown; port?: unknown; since?: unknown };
		try {
			serve = JSON.parse(readFileSync(file, "utf8"));
		} catch {
			continue;
		}
		const pid = typeof serve.pid === "number" && Number.isInteger(serve.pid) && serve.pid > 0 ? serve.pid : 0;
		if (!pid || !processAlive(pid)) continue;
		const port = typeof serve.port === "number" ? serve.port : null;
		out.push({ name, pid, port, since: typeof serve.since === "string" ? serve.since : null, url: port ? `http://127.0.0.1:${port}/` : null });
	}
	return out;
}
