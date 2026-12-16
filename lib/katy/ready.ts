import type { Facts } from "./pr.ts";

// `katy:pr --ready-check`: whether a PR is ready for the pilot to be asked to merge, from what the PR host says and
// nothing else (no model). Read only. It speaks only of the checks listed here: moot or check findings, an independent
// check and the pilot's word are the caller's.

export type Proof = { present: boolean; names: string | null; current: boolean; na: boolean };
export type Value = { present: boolean; filled: boolean };

/**
 * The Proof section of a PR description: its heading line (which may name the commit, `## Proof (at <sha>)`), then
 * everything to the next heading of the same or a higher level.
 */
export function proofSection(body: string): string | null {
	return sectionOf(body, /^proof\b/i);
}

/** A PR description's section whose heading text matches `name`: its heading line, then to the next heading at its level or higher. */
function sectionOf(body: string, name: RegExp): string | null {
	const lines = body.replace(/\r\n/g, "\n").split("\n");
	let level = 0;
	const out: string[] = [];
	let fence = false;
	for (const line of lines) {
		if (/^\s*(```|~~~)/.test(line)) fence = !fence;
		const h = fence ? null : /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
		if (!level) {
			if (h && name.test(h[2]!)) {
				level = h[1]!.length;
				out.push(line);
			}
			continue;
		}
		if (h && h[1]!.length <= level) break;
		out.push(line);
	}
	return level ? out.join("\n") : null;
}

/**
 * Whether the Proof names the PR's head: a 7 to 40 hex token that is a prefix of the head. Otherwise it names an old
 * head (`names`: the one after "commit", if it says) or none. "n/a, <why>" is a proof for a change with nothing to run.
 */
export function readProof(body: string, head: string): Proof {
	const section = proofSection(body);
	if (section === null) return { present: false, names: null, current: false, na: false };
	const sha = head.toLowerCase();
	const tokens = [...section.matchAll(/\b[0-9a-f]{7,40}\b/gi)].map((m) => m[0].toLowerCase());
	const hit = sha ? tokens.find((t) => sha.startsWith(t)) : undefined;
	if (hit) return { present: true, names: hit.slice(0, 7), current: true, na: false };
	// "n/a, why" counts only when the section names no commit at all: one naming an old head is stale, n/a or not.
	const na = tokens.length === 0 && /\bn\/a\b\s*[,:;—-]\s*\S[^\n]{2,}/i.test(section);
	const said = /\bcommit\s+`?([0-9a-f]{7,40})\b/i.exec(section)?.[1]?.toLowerCase();
	return { present: true, names: said ? said.slice(0, 7) : null, current: na, na };
}

/**
 * The Value section of a PR description: who benefits and how. Filled when, past its heading and any template comment
 * or bare bullet, it says something in words; a placeholder (`-`, `n/a`, `none`, `todo`, `tbd`) alone is empty.
 */
export function readValue(body: string): Value {
	const section = sectionOf(body, /^value\b/i);
	if (section === null) return { present: false, filled: false };
	const text = section.split("\n").slice(1).join("\n").replace(/<!--[\s\S]*?(-->|$)/g, "").replace(/^\s*[-*+]\s*/gm, "").trim();
	return { present: true, filled: /[a-z]{3,}/i.test(text) && !/^(n\/a|none|todo|tbd)\W*$/i.test(text) };
}

export type Verdict = {
	repo: string; number: number; url: string; state: string; draft: boolean; head: string; base: string;
	ci: string; behindMain: number | null; mergeable: string; dco: string; proof: Proof; value: Value; ready: boolean; blockers: string[];
};

/** One PR's facts as the spec's answer: `ready` only when every check is read and good, each blocker named. */
export function verdict(repo: string, f: Facts): Verdict {
	const proof = readProof(f.body, f.head);
	const value = readValue(f.body);
	const blockers: string[] = [];
	// A merged or closed PR is not asked to merge: that is its one blocker, whatever else is true of it.
	if (f.state !== "open") return { repo, number: Number(f.id), url: f.url, state: f.state, draft: f.draft, head: f.head, base: f.target, ci: f.ci ?? "unknown", behindMain: f.behind, mergeable: f.mergeable, dco: f.dco ?? "unknown", proof, value, ready: false, blockers: [f.state] };
	if (f.draft) blockers.push("draft");
	if (f.ci === null) blockers.push("CI unreadable");
	else if (f.ci === "none") blockers.push("no CI reported on the head");
	else if (f.ci !== "success") blockers.push(`CI ${f.ci}`);
	if (f.dco === null) blockers.push("DCO unreadable");
	else if (f.dco === "none") blockers.push("no DCO check reported");
	else if (f.dco !== "success") blockers.push(`DCO ${f.dco}`);
	if (f.behind === null) blockers.push("behind main unknown");
	else if (f.behind > 0) blockers.push(`behind ${f.target || "main"} by ${f.behind}`);
	if (f.mergeable === "conflict") blockers.push("conflicts with main");
	else if (f.mergeable === "blocked") blockers.push("blocked by the branch's rules");
	else if (f.mergeable !== "clean") blockers.push("mergeable unknown");
	if (!f.head) blockers.push("head unknown");
	if (!proof.present) blockers.push("no Proof");
	else if (!proof.current) blockers.push(proof.names ? `Proof names ${proof.names}, not the head ${f.head.slice(0, 7)}` : `Proof doesn't name the head ${f.head.slice(0, 7)}`);
	if (!value.present) blockers.push("no Value");
	else if (!value.filled) blockers.push("Value is empty");
	return { repo, number: Number(f.id), url: f.url, state: f.state, draft: f.draft, head: f.head, base: f.target, ci: f.ci ?? "unknown", behindMain: f.behind, mergeable: f.mergeable, dco: f.dco ?? "unknown", proof, value, ready: blockers.length === 0, blockers };
}
