import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { runCmd, type Runner } from "./pr.ts";

// Diagrams as images (goal katy-pr-diagrams): Azure DevOps renders no mermaid in a PR description, so katy:pr --ensure
// draws each diagram to a PNG with mermaid-cli (`mmdc`) and uploads it to the PR. GitHub renders mermaid itself.

/** Draws a mermaid source to PNG bytes, or says why it couldn't; never throws. */
export type DiagramRenderer = (source: string) => Promise<{ ok: true; bytes: Buffer } | { ok: false; hint: string }>;

/** The hint when mmdc isn't installed. */
export const MMDC_MISSING = "mermaid-cli isn't installed (npm i -g @mermaid-js/mermaid-cli, or set KATY_MMDC): Azure DevOps shows each diagram as a link to its doc until it is";

/**
 * A command line split into words, without a shell: whitespace separates them, single quotes keep text as it is, double
 * quotes keep it but for `\"` and `\\`. A backslash elsewhere is kept (a Windows path). Null for an unclosed quote.
 */
export function splitCommand(line: string): string[] | null {
	const words: string[] = [];
	let word = "";
	let open = false;
	for (let i = 0; i < line.length; i++) {
		const c = line[i]!;
		if (/\s/.test(c)) {
			if (open) words.push(word);
			word = "";
			open = false;
			continue;
		}
		open = true;
		if (c === "'") {
			const end = line.indexOf("'", i + 1);
			if (end < 0) return null;
			word += line.slice(i + 1, end);
			i = end;
		} else if (c === '"') {
			let j = i + 1;
			for (; j < line.length && line[j] !== '"'; j++) word += line[j] === "\\" && (line[j + 1] === '"' || line[j + 1] === "\\") ? line[++j] : line[j];
			if (j >= line.length) return null;
			i = j;
		} else word += c;
	}
	if (open) words.push(word);
	return words;
}

/** Windows runs a bare `mmdc` (npm's `mmdc.cmd` shim) only through cmd.exe: each arg double-quoted, none it would expand. */
const cmdSafe = (arg: string) => !/["%!\r\n]/.test(arg);

/** Runs a `.cmd` shim through cmd.exe, as doctor runs npx and az: its args quoted, as `cmdSafe` allows. */
const runShim: Runner = (cmd, args) =>
	new Promise((done) => {
		execFile(cmd, args, { shell: true, timeout: 60_000, windowsHide: true, maxBuffer: 1 << 22 }, (e, stdout, stderr) => {
			const err = e as (NodeJS.ErrnoException & { killed?: boolean }) | null;
			// cmd.exe exits 9009 for a command it can't find.
			const code: number | string = !err ? 0 : err.killed ? "TIMEOUT" : typeof err.code === "number" ? (err.code === 9009 ? "ENOENT" : err.code) : 1;
			done({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
		});
	});

export type MmdcOptions = {
	/** Runs the command (tests pass a fake); else node's execFile, or cmd.exe for a Windows `.cmd` shim. */
	run?: Runner;
	/** The command, with any args of its own (`KATY_MMDC`, split as `splitCommand` does, no shell); else `mmdc`. */
	command?: string;
	/** Chromium without its sandbox, for CI or a VM that can't give it one (`KATY_MMDC_NO_SANDBOX=1`); off by default. */
	noSandbox?: boolean;
	platform?: NodeJS.Platform;
};

/** mermaid-cli: `KATY_MMDC`'s command (else `mmdc`, `mmdc.cmd` on Windows), Chromium's sandbox kept unless asked. */
export function mmdcRenderer(opts: MmdcOptions = {}): DiagramRenderer {
	const line = opts.command ?? (process.env.KATY_MMDC?.trim() || "mmdc");
	const noSandbox = opts.noSandbox ?? process.env.KATY_MMDC_NO_SANDBOX === "1";
	const windows = (opts.platform ?? process.platform) === "win32";
	return async (source) => {
		const words = splitCommand(line);
		if (!words?.length) return { ok: false, hint: `KATY_MMDC isn't a command katy can run: ${JSON.stringify(line)}` };
		let [cmd, ...pre] = words as [string, ...string[]];
		// npm installs mmdc on Windows as mmdc.cmd, which runs only through cmd.exe.
		const shim = windows && !extname(cmd);
		if (shim) cmd = `${cmd}.cmd`;
		const dir = mkdtempSync(join(tmpdir(), "katy-mmdc-"));
		try {
			writeFileSync(join(dir, "in.mmd"), source);
			const args = [...pre, "-q", "-i", join(dir, "in.mmd"), "-o", join(dir, "out.png"), "-b", "white", "-s", "2"];
			if (noSandbox) {
				writeFileSync(join(dir, "puppeteer.json"), JSON.stringify({ args: ["--no-sandbox"] }));
				args.push("-p", join(dir, "puppeteer.json"));
			}
			if (shim && ![cmd, ...args].every(cmdSafe)) return { ok: false, hint: `can't run ${cmd} safely through cmd.exe: an argument holds a quote, % or !` };
			const run = opts.run ?? (shim ? runShim : runCmd);
			let r: Awaited<ReturnType<Runner>>;
			try {
				r = await run(shim && /\s/.test(cmd) ? `"${cmd}"` : cmd, shim ? args.map((a) => `"${a}"`) : args);
			} catch (e) {
				r = { code: 1, stdout: "", stderr: (e as Error).message };
			}
			if (r.code === "ENOENT") return { ok: false, hint: MMDC_MISSING };
			if (r.code === "TIMEOUT") return { ok: false, hint: "mermaid-cli timed out drawing a diagram" };
			if (r.code !== 0) return { ok: false, hint: `mermaid-cli couldn't draw a diagram: ${(r.stderr || r.stdout).trim().split("\n").pop()?.slice(0, 200) ?? ""}` };
			try {
				return { ok: true, bytes: readFileSync(join(dir, "out.png")) };
			} catch {
				return { ok: false, hint: "mermaid-cli drew no image" };
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	};
}
