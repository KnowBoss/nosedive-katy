import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { idOf } from "./canonical-kind.ts";

/** A doc id as core mints it. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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

/**
 * What git reads from the environment to pick a repository, an index or a config: dropped from crud's environment, so
 * a katy run from a git hook or under another tool's GIT_DIR can't point crud's scratch commit at the hero.
 */
const GIT_LOCATION = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE", "GIT_CEILING_DIRECTORIES", "GIT_PREFIX"];

/** An argument cmd.exe passes on as it is once double-quoted: no quote, no `%` or `!` it would expand, no line break. */
export const cmdSafe = (arg: string) => !/["%!\r\n]/.test(arg);

/** The environment crud runs with: katy's own, less git's repository pointers, with `extra` over it. */
export function mintEnv(extra: Record<string, string>, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...base, GIT_TERMINAL_PROMPT: "0" };
	for (const key of GIT_LOCATION) delete env[key];
	return { ...env, ...extra };
}

/**
 * Runs `cmd` with no stdin, bounded by its timeout. On Windows npx is a `.cmd` shim that only cmd.exe runs: each
 * argument goes double-quoted, and one cmd.exe would still expand or split is refused, never run.
 */
export const runMint: MintRun = (cmd, args, options) =>
	new Promise((done) => {
		const shim = process.platform === "win32" && cmd === "npx";
		if (shim && !args.every(cmdSafe)) return done({ code: "unsafe", stdout: "", stderr: "an argument holds a quote, % or ! or a line break, which cmd.exe can't pass to npx safely: move the hero to a plain path" });
		const argv = shim ? args.map((arg) => `"${arg}"`) : args;
		execFile(shim ? `${cmd}.cmd` : cmd, argv, { cwd: options.cwd, env: mintEnv(options.env), timeout: options.timeoutMs, killSignal: "SIGKILL", maxBuffer: 1 << 22, shell: shim, windowsHide: true }, (error, stdout, stderr) => {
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
		const init = spawnSync("git", ["init", "-q", repo], { encoding: "utf8", env: mintEnv({}) });
		if (init.status !== 0) throw new Error(`couldn't make a scratch repo for crud: ${(init.stderr || "").trim()}`);
		const [cmd, ...args] = DEFAULT_NOSEDIVE.split(" ");
		// crud commits the root in the scratch repo, never the hero's: with an identity of its own and no hooks, so a
		// machine with no git identity, or a global hook, mints all the same. That commit goes with the scratch repo.
		const env = { NOSEDIVE_HERO: main, GIT_AUTHOR_NAME: "katy", GIT_AUTHOR_EMAIL: "katy@nosedive.invalid", GIT_COMMITTER_NAME: "katy", GIT_COMMITTER_EMAIL: "katy@nosedive.invalid", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: join(scratch, "no-hooks") };
		const got = await run(cmd!, [...args, "--at", repo, "crud", "katy:effort", seed.gist, "--name", seed.name, "--meta", meta], { cwd: main, env, timeoutMs: MINT_TIMEOUT_MS });
		const printed = got.stdout.trim().split(/\r?\n/).pop()?.trim() ?? "";
		if (got.code !== 0 || !printed) throw new Error(`nosedive crud katy:effort didn't mint the root: ${(got.stderr.trim().split(/\r?\n/).pop() || `exit ${got.code}`).replace(/^nosedive: /, "")}`);
		// crud prints the new doc's path from the hero: it must be a file in the scratch repo, symlinks resolved.
		const real = (p: string) => (existsSync(p) ? realpathSync(p) : p);
		const path = real(resolve(main, printed));
		if (!path.startsWith(real(repo) + sep)) throw new Error(`nosedive crud katy:effort minted ${printed}, not in its scratch repo`);
		const text = readFileSync(path, "utf8");
		// The id names the root's file in the hero (efforts/<name>/<id>.md): only a uuid, as core mints them, is taken.
		const id = idOf(text.split(/\r?\n---\r?\n/)[0] ?? "");
		if (!id || !UUID.test(id) || basename(path) !== `${id}.md`) throw new Error(`nosedive crud katy:effort minted ${printed} with no uuid id katy can take`);
		return { id, text };
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
};

/** The minter `katy:effort --new` uses: core's crud. Swappable for tests, which have no core to run (test-crud.ts). */
export const effortMint: { mint: EffortMinter } = { mint: coreMint() };
