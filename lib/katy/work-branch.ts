import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KatyError } from "./channel.ts";
import { git, why } from "./gitx.ts";

// Subject work branches (goal away-branch-signature): katy's branches in a subject repo (any repo but its own hero)
// follow the feat, never the hero's efforts. A feat's work branch for a repo is its scope's `work-branch`: when it has
// none, it is seeded from the best-fitting of the repo doc's `meta.branch-templates` (katy reasons over each template's
// `when`; one template is used without reasoning), else katy's fallback `nosedive/katy.<handle>/<feat-slug>`. Whatever
// is chosen is written to the feat, so it is stable from then on. A dive lands onto it with a rebase and a fast-forward
// push, never a force-push. One resolution, `resolveWorkBranch`, serves every place katy makes or finds one.

/** One of a repo's branch templates: `name`, `form` (`{issue}`, `{workitem}`, `{slug}`, `{user}`, `{feat}`) and `when` it fits. */
export type BranchTemplate = { name: string; form: string; when: string };
/** What a template's form is filled with. A missing issue or work item falls back to the feat slug. */
export type FormVars = { slug: string; feat: string; issue?: string | null; workitem?: string | null; user?: string | null };
/** A resolved work branch: the feat's own, seeded from a template, or katy's fallback; `template` and `reason` say why. */
export type Resolved = { branch: string; source: "feat" | "template" | "fallback"; template: string | null; reason: string | null };
/** Several templates and no pick: katy reasons over their `when` and picks one (`--template <name> --reason <text>`). */
export type Choose = { choose: BranchTemplate[] };

/** The name katy's fallback records as its template. */
export const FALLBACK_TEMPLATE = "katy-fallback";

const unquote = (v: string) => {
	const t = v.trim();
	if (/^".*"$/.test(t)) {
		try {
			return JSON.parse(t) as string;
		} catch {
			return t.slice(1, -1);
		}
	}
	return t.replace(/^'(.*)'$/, "$1").replace(/''/g, "'");
};
const headOf = (text: string) => /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";

/**
 * Pilot katy's handle in one hero: the first 8 hex digits of sha256("<hero id>:<pilot doc id>"). No ruleset goes in, so
 * signing new rules never moves it. Frozen in the pilot doc's `meta.handle` on first use (`frozenHandle`).
 */
export function katyHandle(heroId: string, pilotDocId: string): string {
	return createHash("sha256").update(`${heroId}:${pilotDocId}`).digest("hex").slice(0, 8);
}

/** A feat's slug: its name lowercased, runs of anything but letters and digits made one `-`, at most 48 characters. */
export function slugOf(text: string): string {
	const s = text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
	return (s.slice(0, 48).replace(/-+$/, "") || "work");
}

/**
 * A name made a valid git branch: whitespace and the characters git refuses (`~^:?*[\`, control characters) become `-`,
 * `..` and `@{` are broken, empty, dot-led and `.lock` components dropped or mended, slashes and dashes collapsed.
 */
export function sanitizeRef(name: string): string {
	let s = name.replace(/[\u0000-\u0020\u007f~^:?*[\\]+/g, "-").replace(/@\{/g, "-").replace(/\.{2,}/g, ".");
	const parts = s.split("/").map((p) => p.replace(/^[.-]+/, "").replace(/(?:\.lock)+$/i, "").replace(/-{2,}/g, "-").replace(/[.-]+$/, "")).filter(Boolean);
	s = parts.join("/");
	if (s === "@" || !s) return "work";
	return s;
}

/**
 * A template's form filled: `{slug}` the feat slug, `{feat}` the feat's name, `{user}` the pilot, `{issue}` and
 * `{workitem}` theirs. A missing issue or work item falls back to the feat slug; when the form names `{slug}` too, the
 * placeholder goes with one separator beside it instead, so `bugfix/{issue}-{slug}` reads `bugfix/<slug>`, not the slug
 * twice. The result is sanitised (`sanitizeRef`).
 */
export function fillForm(form: string, v: FormVars): string {
	let out = form;
	const hasSlug = /\{slug\}/.test(form);
	for (const key of ["issue", "workitem"] as const) {
		const value = v[key]?.toString().trim();
		if (value) out = out.replaceAll(`{${key}}`, value);
		else if (hasSlug) out = out.replace(new RegExp(`\\{${key}\\}[-_.]?|[-_.]?\\{${key}\\}`, "g"), "");
		else out = out.replaceAll(`{${key}}`, v.slug);
	}
	out = out.replaceAll("{slug}", v.slug).replaceAll("{feat}", v.feat).replaceAll("{user}", v.user?.trim() || "katy");
	return sanitizeRef(out);
}

/** Katy's fallback work branch: `nosedive/katy.<handle>/<feat-slug>`. */
export const fallbackBranch = (handle: string, slug: string) => sanitizeRef(`nosedive/katy.${handle}/${slug}`);

/**
 * The work branch, in order: the feat's set one; else seeded from the repo's templates (one is used as is; of several,
 * `pick`'s, the one katy chose by its `when`, with its reason; with none picked, `{ choose }` lists them); else katy's
 * fallback (which needs the handle). Pure: the caller writes what it answers to the feat.
 */
export function resolveWorkBranch(i: { set: string | null; templates: BranchTemplate[]; pick?: { template: string; reason: string } | null; vars: FormVars; handle: string | null }): Resolved | Choose {
	if (i.set?.trim()) return { branch: i.set.trim(), source: "feat", template: null, reason: null };
	if (i.templates.length) {
		let t: BranchTemplate | undefined;
		let reason: string;
		if (i.pick) {
			t = i.templates.find((x) => x.name === i.pick!.template);
			if (!t) throw new KatyError(`the repo has no branch template ${i.pick.template}: it has ${i.templates.map((x) => x.name).join(", ")}`, 400, "invalid");
			reason = i.pick.reason.trim();
			if (!reason && i.templates.length > 1) throw new KatyError("say why that template fits the feat: --reason <one line>", 400, "invalid");
			reason ||= "the repo's only branch template";
		} else if (i.templates.length === 1) {
			t = i.templates[0]!;
			reason = "the repo's only branch template";
		} else return { choose: i.templates };
		return { branch: fillForm(t.form, i.vars), source: "template", template: t.name, reason: reason.replace(/\s+/g, " ") };
	}
	if (!i.handle) throw new KatyError("no handle for katy's fallback work branch: no pilot doc is known (katy:onboard says who)", 409, "no-pilot");
	return { branch: fallbackBranch(i.handle, i.vars.slug), source: "fallback", template: FALLBACK_TEMPLATE, reason: "the repo has no branch templates" };
}

// ---- reading and writing front matter, line by line (the block form `nosedive crud` writes) ----

/** The lines of `key`'s block under a parent spanning lines [from, to) at `indent`: its own line and the end of its block. */
function findKey(lines: string[], from: number, to: number, indent: number, key: string): { at: number; end: number } | null {
	const pad = " ".repeat(indent);
	for (let i = from; i < to; i++) {
		const l = lines[i]!;
		if (!l.startsWith(pad) || /^\s/.test(l.slice(indent))) continue;
		const k = /^([^:#\s][^:]*):(?:\s|$)/.exec(l.slice(indent))?.[1];
		if (unquote(k ?? "") !== key) continue;
		let end = i + 1;
		while (end < to && (lines[end]!.trim() === "" || (/^\s*/.exec(lines[end]!)![0].length > indent))) end++;
		while (end > i + 1 && lines[end - 1]!.trim() === "") end--;
		return { at: i, end };
	}
	return null;
}

const yamlValue = (v: string) => (/^[A-Za-z0-9._/@+-]+$/.test(v) && !/^[-.]|^(true|false|null|yes|no|on|off|~)$/i.test(v) && !/^\d/.test(v) ? v : JSON.stringify(v));

/** `text` with the nested map key `path` (block form, two spaces per level) set to `value`, made where missing. */
export function setFront(text: string, path: string[], value: string): string {
	const m = /^(---\r?\n)([\s\S]*?)(\r?\n---)/.exec(text);
	if (!m) throw new KatyError("the doc has no front matter", 409, "invalid");
	const lines = m[2]!.split(/\r?\n/);
	let from = 0;
	let to = lines.length;
	for (let depth = 0; depth < path.length; depth++) {
		const indent = depth * 2;
		const key = path[depth]!;
		const last = depth === path.length - 1;
		const hit = findKey(lines, from, to, indent, key);
		if (hit) {
			if (last) {
				lines.splice(hit.at, hit.end - hit.at, `${" ".repeat(indent)}${yamlValue(key)}: ${yamlValue(value)}`);
				return `${m[1]}${lines.join("\n")}${m[3]}${text.slice(m[0].length)}`;
			}
			const rest = lines[hit.at]!.slice(indent).replace(/^[^:]+:/, "").trim();
			if (rest === "{}") lines[hit.at] = `${" ".repeat(indent)}${yamlValue(key)}:`;
			else if (rest) throw new KatyError(`${path.slice(0, depth + 1).join(".")} is written inline (${rest}): write it in block form first`, 409, "invalid");
			from = hit.at + 1;
			to = hit.end;
			continue;
		}
		const add = path.slice(depth).map((k, j) => `${" ".repeat((depth + j) * 2)}${yamlValue(k)}:${depth + j === path.length - 1 ? ` ${yamlValue(value)}` : ""}`);
		lines.splice(to, 0, ...add);
		return `${m[1]}${lines.join("\n")}${m[3]}${text.slice(m[0].length)}`;
	}
	return text;
}

/** The nested map value `path` of a doc's front matter (block form), unquoted, or null. */
export function getFront(text: string, path: string[]): string | null {
	const lines = headOf(text).split(/\r?\n/);
	let from = 0;
	let to = lines.length;
	for (let depth = 0; depth < path.length; depth++) {
		const hit = findKey(lines, from, to, depth * 2, path[depth]!);
		if (!hit) return null;
		if (depth === path.length - 1) {
			const v = lines[hit.at]!.slice(depth * 2).replace(/^[^:]+:/, "").trim();
			return v ? unquote(v) : null;
		}
		from = hit.at + 1;
		to = hit.end;
	}
	return null;
}

/**
 * Each scope's `work-branch` in a doc's front matter, by repo id: the block form (`  - <id>:` then `      work-branch: x`)
 * and the flow form (`  - <id>: {work-branch: x}`).
 */
export function scopeWorkBranches(text: string): Map<string, string> {
	const out = new Map<string, string>();
	const block = /^scopes:[ \t]*\r?\n((?:[ \t-].*(?:\r?\n|$))*)/m.exec(headOf(text))?.[1] ?? "";
	let repo: string | null = null;
	for (const l of block.split(/\r?\n/)) {
		const k = /^ {0,2}- ["']?([^:"'\s]+)["']?:/.exec(l);
		if (k) repo = k[1]!.toLowerCase();
		const wb = /^\s+work-branch:\s*(.+?)\s*$/.exec(l)?.[1] ?? /\bwork-branch:\s*([^,}]+)/.exec(l)?.[1];
		if (wb && repo) out.set(repo, unquote(wb.trim()));
	}
	return out;
}

/** `text` with the scope of `repoId` given `work-branch: branch`: the scope made when missing, a `{}` one opened. */
export function setScopeWorkBranch(text: string, repoId: string, branch: string): string {
	const m = /^(---\r?\n)([\s\S]*?)(\r?\n---)/.exec(text);
	if (!m) throw new KatyError("the doc has no front matter", 409, "invalid");
	const lines = m[2]!.split(/\r?\n/);
	const line = `      work-branch: ${yamlValue(branch)}`;
	const done = () => `${m[1]}${lines.join("\n")}${m[3]}${text.slice(m[0].length)}`;
	const at = lines.findIndex((l) => /^scopes:\s*$/.test(l));
	if (at < 0) {
		if (lines.some((l) => /^scopes:/.test(l))) throw new KatyError("the feat's scopes are written inline: write them in block form first", 409, "invalid");
		const meta = lines.findIndex((l) => /^meta:/.test(l));
		lines.splice(meta < 0 ? lines.length : meta, 0, "scopes:", `  - ${repoId}:`, line);
		return done();
	}
	let end = at + 1;
	while (end < lines.length && /^[ \t-]/.test(lines[end]!)) end++;
	for (let i = at + 1; i < end; i++) {
		const k = /^ {0,2}- ["']?([^:"'\s]+)["']?:\s*(.*)$/.exec(lines[i]!);
		if (!k || k[1]!.toLowerCase() !== repoId.toLowerCase()) continue;
		const rest = k[2]!.trim();
		if (rest && rest !== "{}") throw new KatyError(`the feat's scope ${repoId} is written inline: write it in block form first`, 409, "invalid");
		if (rest === "{}") lines[i] = lines[i]!.replace(/:\s*\{\}\s*$/, ":");
		let j = i + 1;
		while (j < end && !/^ {0,2}- /.test(lines[j]!)) {
			if (/^\s+work-branch:/.test(lines[j]!)) {
				lines[j] = line;
				return done();
			}
			j++;
		}
		lines.splice(i + 1, 0, line);
		return done();
	}
	lines.splice(end, 0, `  - ${repoId}:`, line);
	return done();
}

/** A repo doc's `meta.branch-templates`: each item's `name`, `form` and `when`; an item missing `name` or `form` is skipped. */
export function branchTemplates(text: string): BranchTemplate[] {
	const lines = headOf(text).split(/\r?\n/);
	const meta = findKey(lines, 0, lines.length, 0, "meta");
	if (!meta) return [];
	const hit = findKey(lines, meta.at + 1, meta.end, 2, "branch-templates");
	if (!hit) return [];
	const items: Record<string, string>[] = [];
	for (const l of lines.slice(hit.at + 1, hit.end)) {
		const dash = /^\s*-\s+(.*)$/.exec(l);
		const body = dash ? dash[1]! : l.trim();
		if (dash) items.push({});
		const kv = /^([\w-]+):\s*(.*)$/.exec(body);
		if (kv && items.length) items[items.length - 1]![kv[1]!] = unquote(kv[2]!);
	}
	return items.filter((x) => x.name && x.form).map((x) => ({ name: x.name!, form: x.form!, when: x.when ?? "" }));
}

/** The issue (`meta.issue`, else `issue 123` in the name or gist) and ADO work item (`meta.workitem`/`work-item`, else `AB#123`) a feat names. */
export function featRefs(text: string): { issue: string | null; workitem: string | null } {
	const name = getFront(text, ["name"]) ?? "";
	const gist = getFront(text, ["gist"]) ?? "";
	const issue = getFront(text, ["meta", "issue"]) ?? /(?:^|[^a-z])issue[-_ #]*(\d+)/i.exec(`${name} ${gist}`)?.[1] ?? null;
	const workitem = getFront(text, ["meta", "workitem"]) ?? getFront(text, ["meta", "work-item"]) ?? /\bab#(\d+)|work[- ]?item[-_ #]*(\d+)/i.exec(`${name} ${gist}`)?.slice(1).find(Boolean) ?? null;
	return { issue: issue?.replace(/^#/, "") || null, workitem: workitem?.replace(/^#/, "") || null };
}

// ---- the hero's docs ----

/** A repo doc of the hero by id or name: `.nosedive/repos/<id>.md`. */
export function repoDocOf(heroDir: string, ref: string): { id: string; name: string; path: string; text: string } {
	const dir = join(heroDir, ".nosedive", "repos");
	let files: string[] = [];
	try {
		files = readdirSync(dir).filter((f) => f.endsWith(".md"));
	} catch { /* none */ }
	const want = ref.trim().toLowerCase();
	for (const f of files) {
		const text = readFileSync(join(dir, f), "utf8");
		const id = getFront(text, ["id"])?.toLowerCase() ?? "";
		const name = getFront(text, ["name"]) ?? "";
		if (id === want || name.toLowerCase() === want) return { id, name: name || id, path: join(dir, f), text };
	}
	throw new KatyError(`${JSON.stringify(ref)} names no repo doc in .nosedive/repos/`, 404, "no-repo");
}

/** A feat doc in this checkout: `kb/<id>.md`, else an effort root's folder (`efforts/<name>/<id>.md`). */
export function featFile(heroDir: string, id: string): string {
	const quid = id.trim().toLowerCase();
	const candidates = [join(heroDir, "kb", `${quid}.md`)];
	try {
		for (const e of readdirSync(join(heroDir, "efforts"), { withFileTypes: true })) if (e.isDirectory()) candidates.push(join(heroDir, "efforts", e.name, `${quid}.md`));
	} catch { /* no efforts */ }
	const hit = candidates.find((p) => existsSync(p) && getFront(readFileSync(p, "utf8"), ["id"])?.toLowerCase() === quid);
	if (!hit) throw new KatyError(`${JSON.stringify(id)} isn't a feat doc in this checkout (kb/ or an effort's folder)`, 404, "no-feat");
	return hit;
}

/**
 * The pilot's katy handle, frozen: the pilot doc's `meta.handle` when it holds one (8 hex), else computed
 * (`katyHandle`) and written there. `frozen` says whether it was written now.
 */
export function frozenHandle(heroId: string, pilotDoc: string, dryRun = false): { handle: string; frozen: boolean } {
	const text = readFileSync(pilotDoc, "utf8");
	const kept = getFront(text, ["meta", "handle"]);
	if (kept && /^[0-9a-f]{8}$/.test(kept)) return { handle: kept, frozen: false };
	const id = getFront(text, ["id"]);
	if (!id) throw new KatyError(`the pilot doc ${pilotDoc} has no id`, 409, "no-pilot");
	const handle = katyHandle(heroId, id);
	if (!dryRun) writeFileSync(pilotDoc, setFront(text, ["meta", "handle"], handle));
	return { handle, frozen: !dryRun };
}

export type WorkBranchAnswer = (Resolved & { repo: { id: string; name: string }; feat: { id: string; name: string; path: string }; written: boolean; handle: string | null }) | (Choose & { repo: { id: string; name: string }; feat: { id: string; name: string; path: string } });

/**
 * The feat's work branch on a repo, resolved (`resolveWorkBranch`) and written to the feat: the scope's `work-branch`,
 * and with a seed `meta.work-branch-seeds.<repo id>.template` and `.reason`, so the thread can show them. `branch` sets
 * it outright (an existing subject branch kept, as in the migration); `pick` is katy's template choice. Nothing is
 * committed: the answer's `written` says the feat file changed.
 */
export function featWorkBranch(o: { heroDir: string; heroId: string; feat: string; repo: string; pilotDoc: string | null; pilot?: string | null; branch?: string | null; pick?: { template: string; reason: string } | null; issue?: string | null; workitem?: string | null; dryRun?: boolean }): WorkBranchAnswer {
	const path = featFile(o.heroDir, o.feat);
	const text = readFileSync(path, "utf8");
	const repo = repoDocOf(o.heroDir, o.repo);
	const feat = { id: getFront(text, ["id"])!.toLowerCase(), name: getFront(text, ["name"]) ?? o.feat, path };
	const given = o.branch?.trim() ? sanitizeRef(o.branch.trim()) : null;
	if (o.branch?.trim() && given !== o.branch.trim()) throw new KatyError(`"${o.branch}" isn't a valid branch name (as git would take it: ${given})`, 400, "invalid");
	const set = given ?? scopeWorkBranches(text).get(repo.id) ?? null;
	const refs = featRefs(text);
	const vars: FormVars = { slug: slugOf(feat.name), feat: feat.name, issue: o.issue ?? refs.issue, workitem: o.workitem ?? refs.workitem, user: o.pilot ?? null };
	const templates = branchTemplates(repo.text);
	// The handle is only frozen when the fallback is the answer.
	const needsHandle = !set && !templates.length;
	const handle = needsHandle && o.pilotDoc ? frozenHandle(o.heroId, o.pilotDoc, o.dryRun).handle : null;
	const r = resolveWorkBranch({ set, templates, pick: o.pick ?? null, vars, handle });
	const ids = { repo: { id: repo.id, name: repo.name }, feat };
	if ("choose" in r) return { ...r, ...ids };
	let next = text;
	if (r.source !== "feat" || given) next = setScopeWorkBranch(next, repo.id, r.branch);
	if (r.source !== "feat") {
		next = setFront(next, ["meta", "work-branch-seeds", repo.id, "template"], r.template ?? "");
		next = setFront(next, ["meta", "work-branch-seeds", repo.id, "reason"], r.reason ?? "");
	}
	const written = next !== text && !o.dryRun;
	if (written) writeFileSync(path, next);
	const seeded = r.source === "feat" ? { template: getFront(text, ["meta", "work-branch-seeds", repo.id, "template"]), reason: getFront(text, ["meta", "work-branch-seeds", repo.id, "reason"]) } : {};
	return { ...r, ...seeded, ...ids, written, handle };
}

/**
 * Lands a dive onto its feat's work branch from the dive's checkout `dir`: fetches the work branch, rebases HEAD onto it
 * (when it exists), and pushes HEAD to it as a fast-forward, never forced; a push that loses a race (another pilot's katy
 * landed first) fetches and rebases once more. A rebase conflict is aborted and refused. `pr` is the command that opens
 * the PR from it.
 */
export async function landOnWorkBranch(o: { dir: string; branch: string; remote?: string; trunk?: string | null }): Promise<{ branch: string; head: string; created: boolean; rebased: boolean; pr: string }> {
	const remote = o.remote ?? "origin";
	const tracking = `refs/remotes/${remote}/${o.branch}`;
	if (!existsSync(o.dir) || (await git(o.dir, ["rev-parse", "--is-inside-work-tree"])).code !== 0) throw new KatyError(`${o.dir} isn't a git checkout: --land takes the dive's checkout`, 400, "invalid");
	let created = false;
	let rebased = false;
	for (let attempt = 0; attempt < 2; attempt++) {
		const exists = (await git(o.dir, ["ls-remote", "--exit-code", "--heads", remote, `refs/heads/${o.branch}`])).code === 0;
		if (exists) {
			const f = await git(o.dir, ["fetch", "-q", remote, `+refs/heads/${o.branch}:${tracking}`]);
			if (f.code !== 0) throw new KatyError(`couldn't fetch ${o.branch} from ${remote}: ${why(f)}`, 502, "fetch-failed");
			const behind = (await git(o.dir, ["merge-base", "--is-ancestor", tracking, "HEAD"])).code !== 0;
			if (behind) {
				// A rebase writes commits: with no git identity it fails, and that isn't a conflict.
				const ident = await git(o.dir, ["var", "GIT_COMMITTER_IDENT"]);
				if (ident.code !== 0) throw new KatyError(`the dive's checkout has no git identity, so it can't be rebased onto ${o.branch}: set user.name and user.email (git config) in ${o.dir}, then land again (${why(ident)})`, 400, "no-identity");
				const r = await git(o.dir, ["-c", "core.editor=true", "rebase", "-q", tracking]);
				if (r.code !== 0) {
					await git(o.dir, ["rebase", "--abort"]);
					throw new KatyError(`the dive doesn't rebase cleanly onto ${o.branch}: rebase it by hand, then land again (${why(r)})`, 409, "conflict");
				}
				rebased = true;
			}
		}
		const p = await git(o.dir, ["push", "-q", remote, `HEAD:refs/heads/${o.branch}`]);
		if (p.code === 0) {
			created = !exists;
			const head = (await git(o.dir, ["rev-parse", "HEAD"])).stdout.trim();
			return { branch: o.branch, head, created, rebased, pr: `gh pr create --head ${o.branch}${o.trunk ? ` --base ${o.trunk}` : ""} (or az repos pr create --source-branch ${o.branch})` };
		}
		if (attempt === 1 || !/rejected|non-fast-forward|fetch first/i.test(p.stderr)) throw new KatyError(`push to ${o.branch} refused: ${why(p)} (never forced)`, 409, "push-refused");
	}
	throw new KatyError(`push to ${o.branch} refused`, 409, "push-refused");
}
