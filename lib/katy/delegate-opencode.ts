// katy:delegate's opencode adapter (goal katy-delegate).
//
// `opencode run "<one line>" --dir <tree> -m <model> --format json -f <brief.md>`: the brief goes as an attached file,
// since on Windows opencode's launcher cuts a multi-line message at its first newline. Never `--auto`: what may run is
// set by permissions, passed in OPENCODE_CONFIG_CONTENT, so the external-directory guard denies everything outside the
// tree but the directories the config lists. A resume is `--continue` in the same tree.

import type { Adapter, AdapterJob, Launch } from "./delegate-harness.ts";

export const OPENCODE_MESSAGE = "Read the attached brief and do exactly what it says.";
export const OPENCODE_RESUME = "The usage limit has reset: carry on with the brief where you left off, then finish with the report it asks for.";

/** A directory as opencode's patterns match it: both slash styles on Windows, each with `/**` (`\**`) under it. */
function patterns(dir: string): string[] {
	const fwd = dir.replace(/\\/g, "/").replace(/\/+$/, "");
	const back = fwd.replace(/\//g, "\\");
	return [...new Set([`${fwd}/**`, `${back}\\**`])];
}

/** OPENCODE_CONFIG_CONTENT: external directories denied (`*`), then each listed one allowed. */
export function opencodeConfig(dirs: string[]): string {
	const external: Record<string, string> = { "*": "deny" };
	for (const dir of dirs) for (const p of patterns(dir)) external[p] = "allow";
	return JSON.stringify({ permission: { external_directory: external } });
}

const launch = (job: AdapterJob, extra: string[], message: string): Launch => ({
	cmd: "opencode",
	// The message first: -f takes every word after it as a file.
	args: ["run", message, "--dir", job.tree, "-m", job.model, "--format", "json", ...extra],
	env: { OPENCODE_CONFIG_CONTENT: opencodeConfig(job.dirs) },
	cwd: job.tree,
});

/** The last assistant message's text from `--format json`'s events (each line one JSON event); else the raw output. */
export function opencodeReport(stdout: string): string {
	const texts: { message: string; text: string }[] = [];
	let parsed = 0;
	for (const line of stdout.split(/\r?\n/)) {
		if (!line.trim().startsWith("{")) continue;
		try {
			const event = JSON.parse(line) as { type?: string; part?: { type?: string; text?: string; messageID?: string } };
			parsed++;
			const part = event.part;
			if ((event.type === "text" || part?.type === "text") && typeof part?.text === "string") texts.push({ message: part.messageID ?? "", text: part.text });
		} catch { /* not an event */ }
	}
	if (!parsed) return stdout.trim();
	const last = texts.at(-1);
	if (!last) return "";
	return texts.filter((t) => t.message === last.message).map((t) => t.text).join("\n\n").trim();
}

export const opencode: Adapter = {
	name: "opencode",
	defaultModel: "github-copilot/claude-opus-5.5",
	start: (job) => launch(job, ["-f", job.briefFile], OPENCODE_MESSAGE),
	resume: (job) => launch(job, ["--continue"], OPENCODE_RESUME),
	report: opencodeReport,
	async checkModel(model, probe) {
		const r = await probe("opencode", ["models"]);
		if (!r.ok) return `opencode models failed, so ${model} couldn't be checked: ${r.out.trim().split(/\r?\n/).at(-1) ?? ""}`;
		const models = r.out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
		return models.includes(model) ? null : `opencode doesn't offer ${model} (opencode models lists ${models.length}); pick one it lists with --model, or set delegate.models.opencode.`;
	},
};
