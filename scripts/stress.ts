#!/usr/bin/env node
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The stress check for tests that must hold on a busy machine (#330): runs each test file as `copies` parallel copies at
 * once, all files together, for `rounds` rounds, and prints how often each failed, with the first lines of each failure.
 * Exits 1 when any copy failed. The copies are the load: with the defaults, 20 test processes at once, each with the
 * processes it starts itself (queue.test.ts starts 16 at a time). Copies times files is capped at `MAX_PROCESSES` test
 * processes at once, so a slip in the arguments can't swamp the machine.
 *
 *     node scripts/stress.ts                                  # the lock and concurrency tests, 5 copies, 10 rounds
 *     node scripts/stress.ts --copies 8 --rounds 3 lib/katy/log-lock.test.ts
 */
const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_FILES = ["lib/katy/rotate.test.ts", "lib/katy/log-lock.test.ts", "lib/katy/queue.test.ts", "lib/katy/approvals.test.ts"];
/** The most test processes a round starts at once. */
const MAX_PROCESSES = 32;

function parse(args: string[]): { copies: number; rounds: number; files: string[] } {
	let copies = 5;
	let rounds = 10;
	const files: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!;
		if (arg === "--copies" || arg === "--rounds") {
			const value = Number(args[++i]);
			if (!Number.isInteger(value) || value < 1) throw new Error(`${arg} takes a whole number of 1 or more`);
			if (arg === "--copies") copies = value;
			else rounds = value;
		} else files.push(arg);
	}
	const chosen = (files.length ? files : DEFAULT_FILES).map((file) => resolve(repo, file));
	if (copies * chosen.length > MAX_PROCESSES) throw new Error(`${copies} copies of ${chosen.length} files is ${copies * chosen.length} test processes at once, over the cap of ${MAX_PROCESSES}: use fewer copies or files`);
	return { copies, rounds, files: chosen };
}

/** One copy of a test file: whether it passed, and its failing tests' lines when it didn't. */
function runCopy(file: string): Promise<{ ok: boolean; failures: string[] }> {
	return new Promise((done) => {
		const child = spawn(process.execPath, ["--test", "--test-reporter=spec", file], { cwd: repo, stdio: ["ignore", "pipe", "pipe"] });
		let out = "";
		child.stdout.on("data", (data) => (out += data));
		child.stderr.on("data", (data) => (out += data));
		child.on("close", (code) => {
			const at = out.indexOf("✖ failing tests:");
			const failures = at < 0 ? [] : out.slice(at).split("\n").filter((line) => /^✖ |^\s+(Error|AssertionError)/.test(line)).slice(1, 9);
			done({ ok: code === 0, failures });
		});
	});
}

async function main() {
	const { copies, rounds, files } = parse(process.argv.slice(2));
	const failed = new Map<string, number>(files.map((file) => [file, 0]));
	for (let round = 1; round <= rounds; round++) {
		const started = Date.now();
		const runs = files.flatMap((file) => Array.from({ length: copies }, () => runCopy(file).then((result) => ({ file, ...result }))));
		const results = await Promise.all(runs);
		for (const { file, ok, failures } of results) {
			if (ok) continue;
			failed.set(file, failed.get(file)! + 1);
			console.log(`round ${round}: ${file.slice(repo.length + 1)} failed\n  ${failures.join("\n  ")}`);
		}
		console.log(`round ${round}/${rounds}: ${results.filter((result) => !result.ok).length} of ${results.length} failed (${((Date.now() - started) / 1000).toFixed(1)} s)`);
	}
	for (const [file, count] of failed) console.log(`${file.slice(repo.length + 1)}: ${count} of ${copies * rounds} failed`);
	process.exitCode = [...failed.values()].some((count) => count > 0) ? 1 : 0;
}

await main();
