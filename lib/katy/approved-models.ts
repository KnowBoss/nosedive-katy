import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, isAbsolute, resolve } from "node:path";
import { repoDocs } from "./assess.ts";
import { git, type Hero } from "./hero.ts";
import { modelKey } from "./tested-setups.ts";

/**
 * The models approved to do work in KnowBoss repos, for every pilot, vendored in katy beside the tested setups. Unlike a
 * tested setup, an unapproved model is no ask: while a session's working model isn't one of these, katy refuses each
 * command that reaches a KnowBoss repo (code `unapproved-model`), and the pilot's yes to an untested setup doesn't lift
 * it. It changes only through a reviewed PR; katy never fetches it. Each is matched loosely (`modelKey`), so
 * `claude-opus-5-5` and `Opus 5.5` both match.
 */
export const APPROVED_MODELS: readonly string[] = ["Opus 5.5", "Opus 5.6", "GPT-6.2 Sol", "GPT-6.2 Astra", "GPT-6.3 Astra"];

export const APPROVED_MODELS_FILE = "lib/katy/approved-models.ts";

/** Whether `model` is an approved one; no model given is not. */
export function approvedModel(model: string | null | undefined): boolean {
	const key = modelKey(model);
	return Boolean(key) && APPROVED_MODELS.some((approved) => modelKey(approved) === key);
}

/** The GitHub owner whose repos the approved-model gate guards. */
export const KNOWBOSS_OWNER = "KnowBoss";

/** The hosts that are github.com: the site, its `www.`, and `ssh.github.com` (GitHub's SSH over port 443). */
const GITHUB_HOSTS = new Set(["github.com", "www.github.com", "ssh.github.com"]);

/**
 * A remote URL's host (lowercased), owner and repo, in any form git takes: `scheme://[user@]host[:port]/owner/repo`
 * (https, http, git, ssh, the scheme in any case) or scp-style `[user@]host:owner/repo`, with a trailing `.git`, `/`, query
 * or fragment dropped. `ssh` says whether git reaches it over SSH, where the host may be an alias. Null for a local path,
 * `file://`, or a path that isn't `owner/repo`.
 */
export function remoteParts(url: string | null | undefined): { host: string; owner: string; repo: string; ssh: boolean } | null {
	const u = (url ?? "").trim();
	let host: string;
	let path: string;
	let ssh: boolean;
	const full = u.match(/^([a-z][a-z0-9+.-]*):\/\/(?:[^@/]*@)?([^/:?#]+)(?::\d*)?(\/[^?#]*)?/i);
	if (full) {
		const scheme = full[1]!.toLowerCase();
		if (scheme === "file") return null;
		[host, path, ssh] = [full[2]!, full[3] ?? "", /ssh/.test(scheme)];
	} else {
		// scp-style: git reads it so only when no `/` comes before the first `:`; a one-letter host is a Windows drive.
		const scp = u.match(/^(?:[^@/:]+@)?([^/:@]{2,}):(?!\/\/)([^?#]*)/);
		if (!scp) return null;
		[host, path, ssh] = [scp[1]!, scp[2]!, true];
	}
	const parts = path.replace(/\/+$/, "").replace(/\.git$/i, "").split("/").filter(Boolean);
	if (parts.length !== 2 || host.startsWith("-")) return null;
	return { host: host.toLowerCase(), owner: parts[0]!, repo: parts[1]!, ssh };
}

/**
 * The host an SSH host alias stands for (`Host work` with `HostName github.com` in the SSH config), as `ssh -G` resolves
 * it without connecting; null when ssh can't say. `config` reads that file instead of the user's.
 */
export function sshHostName(alias: string, config?: string): string | null {
	if (!alias || alias.startsWith("-")) return null;
	const res = spawnSync("ssh", ["-G", ...(config ? ["-F", config] : []), "--", alias], { encoding: "utf8", windowsHide: true, timeout: 5000 });
	if (res.status !== 0) return null;
	const line = (res.stdout ?? "").split(/\r?\n/).find((l) => /^hostname\s/i.test(l));
	return line ? line.replace(/^hostname\s+/i, "").trim().toLowerCase() : null;
}

/**
 * A KnowBoss repo's `github.com/KnowBoss/<name>` when `url` is one, else null: any form git takes for github.com (see
 * remoteParts: any case, a port, a trailing `/`), and an SSH remote whose host is an alias for github.com (`resolveHost`,
 * `ssh -G` by default; asked only for a remote on a `KnowBoss` owner).
 */
export function knowBossRepo(url: string | null | undefined, resolveHost: (alias: string) => string | null = sshHostName): string | null {
	const remote = remoteParts(url);
	if (!remote || remote.owner.toLowerCase() !== KNOWBOSS_OWNER.toLowerCase()) return null;
	const github = GITHUB_HOSTS.has(remote.host) || (remote.ssh && GITHUB_HOSTS.has(resolveHost(remote.host) ?? ""));
	return github ? `github.com/${KNOWBOSS_OWNER}/${remote.repo}` : null;
}

/**
 * A KnowBoss repo named in prose: after a github.com host (`https://github.com/`, `www.github.com/`,
 * `git@github.com:`, `ssh://git@github.com/`, `api.github.com/repos/`), or as a bare `KnowBoss/<name>` slug (as `gh -R`
 * takes it) standing on its own, so not right after a word, a path's `/`, a host's `.` or `:`, an `@`, a `\` or a `-`
 * (`/src/KnowBoss/x`, `gitlab.com/KnowBoss/x`, `someone/KnowBoss/x`, `MyKnowBoss/x`). The owner matches
 * case-insensitively, as GitHub's does; `KnowBossy/x` names another owner.
 */
const NAMED_REPO = /(?:(?<![\w.-])(?:[\w-]+\.)*github\.com(?::|\/(?:repos\/)?)|(?<![\w./:@\\-]))KnowBoss\/([\w.-]+)/gi;

/**
 * The KnowBoss repos a text names, such as a subagent's brief, each once, as `github.com/KnowBoss/<name>`. This is the
 * whole of how the Agent hook reads a brief: a brief that names a KnowBoss repo (NAMED_REPO) counts as work there,
 * whatever it asks, since katy can't tell reading from writing in prose; a deny costs the session a switch to an approved
 * model, a miss would let unapproved work through. A name is a GitHub repo name (letters, digits, `.`, `_`, `-`), with a
 * trailing `.git` and sentence punctuation dropped; `.` and `..` are none. Not named, so not counted: the owner alone
 * (`KnowBoss`), a repo's name without its owner (`nosedive-katy`), a local path and another host's URL. The hook judges
 * those by the work tree katy placed the subagent in (its origin), else the hero's.
 */
export function knowBossReposIn(text: string | null | undefined): string[] {
	const found = new Map<string, string>();
	for (const m of (text ?? "").matchAll(NAMED_REPO)) {
		const name = m[1]!.replace(/\.+$/, "").replace(/\.git$/i, "").replace(/\.+$/, "");
		if (!name) continue;
		const repo = `github.com/${KNOWBOSS_OWNER}/${name}`;
		if (!found.has(repo.toLowerCase())) found.set(repo.toLowerCase(), repo);
	}
	return [...found.values()];
}

/**
 * The remotes a work tree's origin stands for: every URL git fetches from and pushes to (`remote.origin.url`, and
 * `remote.origin.pushurl` when set, as `git remote get-url` gives them, `insteadOf` applied), each once. A hosted URL is
 * itself. A local path (a nosedive cache mirror, a dock's clone) stands for what it mirrors: the hero's repo doc whose id
 * names it (`<cache>/<repo id>.git`), else that repo's own origin, followed a few hops. Empty for no origin.
 */
export function remotesOf(hero: Hero | null, dir: string, hops = 3): string[] {
	if (!existsSync(dir)) return [];
	const urls = new Set<string>();
	for (const push of [[], ["--push"]]) {
		const got = git(dir, "remote", "get-url", ...push, "--all", "origin");
		if (got.ok) for (const line of got.out.split(/\r?\n/)) if (line.trim()) urls.add(line.trim());
	}
	return [...new Set([...urls].flatMap((url) => followRemote(hero, url, dir, hops)))];
}

function followRemote(hero: Hero | null, url: string, from: string, hops: number): string[] {
	const hosted = remoteParts(url) || (/^[a-z][a-z0-9+.-]*:\/\//i.test(url) && !/^file:\/\//i.test(url)) || /^[^/:]+@[^:]+:/.test(url);
	if (hosted) return [url];
	const path = /^file:\/\//i.test(url) ? url.slice("file://".length) : isAbsolute(url) ? url : resolve(from, url);
	const id = basename(path).replace(/\.git$/, "");
	const doc = hero ? repoDocs(hero.dir).find((d) => d.id === id && d.origin) : undefined;
	if (doc?.origin) return [doc.origin];
	const next = hops > 0 ? remotesOf(hero, path, hops - 1) : [];
	return next.length ? next : [url];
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
	for (const url of remotesOf(target.hero, target.worktree ?? target.hero.dir)) add(url);
	for (const repo of knowBossReposIn(target.text)) found.add(repo);
	return [...found];
}

/**
 * Why `what` may not run: it reaches a KnowBoss repo while the model doing it isn't approved. That is the session's working
 * model (`observed`, else `self-reported`), or, for a subagent, the model its Agent call names (`agent-call`). Null when it
 * reaches none, or the model is approved. No yes lifts it. The fix it names is a switch of the model the work runs on,
 * never a claim to katy: what katy is told doesn't change what runs.
 */
export function unapprovedModel(what: string, model: string | null | undefined, source: "observed" | "self-reported" | "agent-call" | "reconnect", reached: readonly string[]): string | null {
	if (!reached.length || approvedModel(model)) return null;
	const head = `only an approved model may do work in KnowBoss repos, and ${what} reaches ${reached.join(", ")}.`;
	const list = `the approved models are ${APPROVED_MODELS.join(", ")} (${APPROVED_MODELS_FILE}). The pilot's yes to an untested setup (katy:setup --confirm) doesn't lift this.`;
	if (source === "agent-call") return `${head} The Agent call asks for ${model ?? "no model"} for it, which isn't approved (a model alias such as opus names no exact model, so is none); ${list} Leave out the call's model, so the subagent runs on this session's, or name an approved one.`;
	// `reconnect`: unknown since a reconnect that left out --model (katy issue #138), whatever was said or seen before it.
	const said = model ? `${model} (${source})` : source === "reconnect" ? "unknown (the session reconnected without --model, and katy's hooks have seen none since)" : "unknown (the session gave no --model and katy's hooks have seen none)";
	return `${head} This session's working model is ${said}; ${list} Switch the session to an approved model in the harness itself (in Claude Code, /model), or leave this work to a session on one; work outside KnowBoss repos goes on as before.`;
}
