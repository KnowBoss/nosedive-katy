import { existsSync } from "node:fs";
import { basename, isAbsolute, resolve } from "node:path";
import { repoDocs } from "./assess.ts";
import { git, type Hero } from "./hero.ts";
import { parseOrigin } from "./pr.ts";
import { modelKey } from "./tested-setups.ts";

/**
 * The models approved to do work in KnowBoss repos, for every pilot, vendored in katy beside the tested setups. Unlike a
 * tested setup, an unapproved model is no ask: while a session's working model isn't one of these, katy refuses each
 * command that reaches a KnowBoss repo (code `unapproved-model`), and the pilot's yes to an untested setup doesn't lift
 * it. It changes only through a reviewed PR; katy never fetches it. Each is matched loosely (`modelKey`), so
 * `claude-opus-5-5` and `Opus 5.5` both match.
 */
export const APPROVED_MODELS: readonly string[] = ["Opus 5.5"];

export const APPROVED_MODELS_FILE = "lib/katy/approved-models.ts";

/** Whether `model` is an approved one; no model given is not. */
export function approvedModel(model: string | null | undefined): boolean {
	const key = modelKey(model);
	return Boolean(key) && APPROVED_MODELS.some((approved) => modelKey(approved) === key);
}

/** The GitHub owner whose repos the approved-model gate guards. */
export const KNOWBOSS_OWNER = "KnowBoss";

/** A KnowBoss repo's `github.com/KnowBoss/<name>` when `url` is one (any form git takes for github.com), else null. */
export function knowBossRepo(url: string | null | undefined): string | null {
	const origin = parseOrigin(url);
	if (origin?.host !== "github" || origin.owner.toLowerCase() !== KNOWBOSS_OWNER.toLowerCase()) return null;
	return `github.com/${KNOWBOSS_OWNER}/${origin.repo}`;
}

/** The KnowBoss repos a text names (`github.com/KnowBoss/<name>` or `KnowBoss/<name>`), such as a subagent's brief, each once. */
export function knowBossReposIn(text: string | null | undefined): string[] {
	const found = new Set<string>();
	for (const m of (text ?? "").matchAll(/\bKnowBoss\/([A-Za-z0-9._-]*[A-Za-z0-9_-])/gi)) found.add(`github.com/${KNOWBOSS_OWNER}/${m[1]!.replace(/\.git$/, "")}`);
	return [...found];
}

/**
 * The remote a work tree's origin stands for. A hosted URL is itself. A local path (a nosedive cache mirror, a dock's
 * clone) stands for what it mirrors: the hero's repo doc whose id names it (`<cache>/<repo id>.git`), else that repo's own
 * origin, followed a few hops. Null for no origin, or one katy can't follow.
 */
export function remoteOf(hero: Hero | null, dir: string, hops = 3): string | null {
	const got = existsSync(dir) ? git(dir, "remote", "get-url", "origin") : { ok: false, out: "" };
	if (!got.ok || !got.out) return null;
	return followRemote(hero, got.out, dir, hops);
}

function followRemote(hero: Hero | null, url: string, from: string, hops: number): string | null {
	const hosted = parseOrigin(url) || (/^[a-z][a-z0-9+.-]*:\/\//i.test(url) && !url.startsWith("file://")) || /^[^/:]+@[^:]+:/.test(url);
	if (hosted) return url;
	const path = url.startsWith("file://") ? url.slice("file://".length) : isAbsolute(url) ? url : resolve(from, url);
	const id = basename(path).replace(/\.git$/, "");
	const doc = hero ? repoDocs(hero.dir).find((d) => d.id === id && d.origin) : undefined;
	if (doc?.origin) return doc.origin;
	return hops > 0 ? remoteOf(hero, path, hops - 1) ?? url : url;
}

/** Where a command's work goes: the hero's own origin, a work tree's, or the repos a brief names. */
export type WorkTarget = { hero: Hero; worktree?: string; text?: string };

/** The KnowBoss repos a command's work reaches (none: the approved-model gate doesn't apply). */
export function knowBossReached(target: WorkTarget): string[] {
	const found = new Set<string>();
	const add = (url: string | null) => {
		const repo = knowBossRepo(url);
		if (repo) found.add(repo);
	};
	add(remoteOf(target.hero, target.worktree ?? target.hero.dir));
	for (const repo of knowBossReposIn(target.text)) found.add(repo);
	return [...found];
}

/**
 * Why `what` may not run: it reaches a KnowBoss repo while the session's working model (observed, else self-reported) isn't
 * approved. Null when it reaches none, or the model is approved. No yes lifts it.
 */
export function unapprovedModel(what: string, model: string | null | undefined, source: "observed" | "self-reported", reached: readonly string[]): string | null {
	if (!reached.length || approvedModel(model)) return null;
	const said = model ? `${model} (${source})` : "unknown (the session gave no --model and katy's hooks have seen none)";
	return `only an approved model may do work in KnowBoss repos, and ${what} reaches ${reached.join(", ")}. This session's working model is ${said}; the approved models are ${APPROVED_MODELS.join(", ")} (${APPROVED_MODELS_FILE}). The pilot's yes to an untested setup (katy:setup --confirm) doesn't lift this. Switch the session to an approved model and reconnect (katy:connect <session> --model <id>), or leave this work to a session on one; work outside KnowBoss repos goes on as before.`;
}
