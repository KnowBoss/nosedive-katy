// What katy:delegate needs from an external harness (goal katy-delegate): one small module per harness
// (delegate-opencode.ts, delegate-codex.ts), listed in HARNESSES. Adding a harness means adding one module and its line
// there. An adapter only builds command lines and reads output: the runner (delegate.ts) spawns, and tests inject it.

import { codex } from "./delegate-codex.ts";
import { opencode } from "./delegate-opencode.ts";

/** One run of the harness, as an adapter sees it. All paths absolute. */
export type AdapterJob = {
	/** The work tree the harness builds in (its cwd). */
	tree: string;
	model: string;
	/** The brief, in full, and the file it is written to. */
	brief: string;
	briefFile: string;
	/** Where the harness's final message goes (report.md). */
	reportFile: string;
	/** Directories outside the tree the harness may reach (config `delegate.dirs`). */
	dirs: string[];
};

/** A process to start: `cmd` and its `args` (never through a shell), its extra env, its cwd. stdin is always closed. */
export type Launch = { cmd: string; args: string[]; env: Record<string, string>; cwd: string };

/** Runs a command to completion (used for a model check); injected in tests. */
export type Probe = (cmd: string, args: string[]) => Promise<{ ok: boolean; out: string }>;

export type Adapter = {
	name: string;
	/** The model when neither --model nor the config's `delegate.models.<name>` names one. */
	defaultModel: string;
	/** The first launch. */
	start(job: AdapterJob): Launch;
	/** Resuming the same session after a usage limit. */
	resume(job: AdapterJob): Launch;
	/** The harness's final message from its stdout, when it doesn't write report.md itself (null: it does). */
	report(stdout: string): string | null;
	/** Null when `model` is one the harness offers; else why not. */
	checkModel(model: string, probe: Probe): Promise<string | null>;
};

export const HARNESSES: Record<string, Adapter> = { opencode, codex };

export const harnessNames = () => Object.keys(HARNESSES);

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/**
 * A usage limit in a harness's output, with when it resets, else null. Codex says "You've hit your usage limit. ...
 * try again at 6:42 PM." (sometimes with a date: "try again at Dec 20th, 2026 6:42 PM."); others say "rate limit" or
 * "quota" with "try again in 2 hours" or "resets at 18:42". A limit with no time it names resets in `fallbackMs`. The
 * time is local, the next one after `now`.
 */
export function detectLimit(text: string, now: number, fallbackMs = 60 * 60_000): { until: Date; line: string } | null {
	const lines = text.split(/\r?\n/);
	const hit = lines.findLast((l) => /usage limit|rate limit|quota (?:exceeded|reached)|too many requests|limit reached/i.test(l));
	if (!hit) return null;
	// The limit line and the few after it (the reset time may follow on its own line).
	const at = lines.lastIndexOf(hit);
	const tail = lines.slice(at, at + 4).join(" ");
	const inRel = /(?:try again|resets?|retry) in\s+(?:about\s+)?(\d+)\s*(second|sec|minute|min|hour|hr|day)s?/i.exec(tail);
	if (inRel) {
		const unit = inRel[2]!.toLowerCase();
		const ms = unit.startsWith("s") ? 1000 : unit.startsWith("m") ? 60_000 : unit.startsWith("h") ? 3_600_000 : 86_400_000;
		return { until: new Date(now + Number(inRel[1]) * ms), line: hit.trim() };
	}
	const abs = /(?:try again|resets?|retry)(?: at| after)?\s+(?:([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(?:(\d{4}),?\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([AaPp]\.?[Mm]\.?)?/.exec(tail);
	if (abs && (abs[5] || abs[6])) {
		let hour = Number(abs[4]);
		const minute = Number(abs[5] ?? 0);
		const ampm = abs[6]?.toLowerCase().replace(/\./g, "");
		if (ampm === "pm" && hour < 12) hour += 12;
		if (ampm === "am" && hour === 12) hour = 0;
		const base = new Date(now);
		const month = abs[1] ? MONTHS.indexOf(abs[1].toLowerCase()) : -1;
		if (month >= 0) {
			const d = new Date(abs[3] ? Number(abs[3]) : base.getFullYear(), month, Number(abs[2]), hour, minute);
			if (!abs[3] && d.getTime() < now - 86_400_000) d.setFullYear(d.getFullYear() + 1);
			return { until: d, line: hit.trim() };
		}
		const d = new Date(base.getFullYear(), base.getMonth(), base.getDate(), hour, minute);
		if (d.getTime() <= now) d.setDate(d.getDate() + 1);
		return { until: d, line: hit.trim() };
	}
	return { until: new Date(now + fallbackMs), line: hit.trim() };
}
