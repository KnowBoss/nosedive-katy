import { execFile, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { idOf } from "./canonical-kind.ts";
import { DEFAULT_NOSEDIVE } from "./hooks.ts";

// An effort root is minted by nosedive core's crud, `crud katy:effort`, never written by katy: core owns the canonical
// form (the bare `kind: effort` and katy's scope, pinned to the kind's current version and schema digest), so what
// `katy:effort --new` commits is byte for byte what crud writes. crud mints into a scratch git repo under the hero's
// machine-local `.nosedive/local/katy/`, so the hero's checkout, index and branches stay untouched (katy then commits the
// root on the effort's base with plumbing), and the scratch repo goes again.

/** What an effort root is minted from. */
export type EffortSeed = { name: string; gist: string; lead: string; branch: string };
/** A minted root: the id core gave it, and its text as core wrote it. */
export type MintedRoot = { id: string; text: string };
export type EffortMinter = (main: string, seed: EffortSeed) => Promise<MintedRoot>;
/** Runs a command: its exit code (a string when it couldn't start or was killed), stdout and stderr. */
export type MintRun = (cmd: string, args: string[], options: { cwd: string; env: Record<string, string>; timeoutMs: number }) => Promise<{ code: number | string; stdout: string; stderr: string }>;

/** How long core may take to mint: npx may fetch nosedive's dist-tag first. */
const MINT_TIMEOUT_MS = 60_000;

/** Runs `cmd` with no stdin, bounded by its timeout; on Windows npx is a `.cmd` shim, run through the shell. */
export const runMint: MintRun = (cmd, args, options) =>
	new Promise((done) => {
		const shim = process.platform === "win32" && cmd === "npx";
		execFile(shim ? `${cmd}.cmd` : cmd, args, { cwd: options.cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...options.env }, timeout: options.timeoutMs, killSignal: "SIGKILL", maxBuffer: 1 << 22, shell: shim, windowsHide: true }, (error, stdout, stderr) => {
			const code = !error ? 0 : typeof error.code === "number" ? error.code : String(error.code ?? error.signal ?? "failed");
			done({ code, stdout: String(stdout), stderr: String(stderr) });
		});
	});

/**
 * Mints an effort root with core's crud in the hero at `main` (`run` runs the command): `crud katy:effort <gist> --name
 * <name> --meta <file>` with `--at` a scratch git repo, its meta (`lead`, `hero-branch`) from a JSON file so no value is
 * read as YAML. Throws with core's own words when crud refuses (a katy built before its effort kind, say).
 */
export const coreMint = (run: MintRun = runMint): EffortMinter => async (main, seed) => {
	const local = join(main, ".nosedive", "local", "katy");
	mkdirSync(local, { recursive: true });
	const scratch = mkdtempSync(join(local, "mint-"));
	try {
		const repo = join(scratch, "repo");
		const meta = join(scratch, "meta.json");
		writeFileSync(meta, JSON.stringify({ lead: seed.lead, "hero-branch": seed.branch }));
		const init = spawnSync("git", ["init", "-q", repo], { encoding: "utf8" });
		if (init.status !== 0) throw new Error(`couldn't make a scratch repo for crud: ${(init.stderr || "").trim()}`);
		const [cmd, ...args] = DEFAULT_NOSEDIVE.split(" ");
		// crud commits the root in the scratch repo, never the hero's: with an identity of its own and no hooks, so a
		// machine with no git identity, or a global hook, mints all the same. That commit goes with the scratch repo.
		const env = { NOSEDIVE_HERO: main, GIT_AUTHOR_NAME: "katy", GIT_AUTHOR_EMAIL: "katy@nosedive.invalid", GIT_COMMITTER_NAME: "katy", GIT_COMMITTER_EMAIL: "katy@nosedive.invalid", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: join(scratch, "no-hooks") };
		const got = await run(cmd!, [...args, "--at", repo, "crud", "katy:effort", seed.gist, "--name", seed.name, "--meta", meta], { cwd: main, env, timeoutMs: MINT_TIMEOUT_MS });
		const printed = got.stdout.trim().split(/\r?\n/).pop()?.trim() ?? "";
		if (got.code !== 0 || !printed) throw new Error(`nosedive crud katy:effort didn't mint the root: ${(got.stderr.trim().split(/\r?\n/).pop() || `exit ${got.code}`).replace(/^nosedive: /, "")}`);
		// crud prints the new doc's path from the hero: it must be in the scratch repo.
		const path = resolve(main, printed);
		if (!path.startsWith(repo + sep)) throw new Error(`nosedive crud katy:effort minted ${printed}, not in its scratch repo`);
		const text = readFileSync(path, "utf8");
		const id = idOf(text.split(/\r?\n---\r?\n/)[0] ?? "");
		if (!id || !path.endsWith(`${sep}${id}.md`)) throw new Error(`nosedive crud katy:effort minted ${printed} with no id katy can read`);
		return { id, text };
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
};

/** The minter `katy:effort --new` uses: core's crud. Swappable for tests, which have no core to run (test-crud.ts). */
export const effortMint: { mint: EffortMinter } = { mint: coreMint() };
