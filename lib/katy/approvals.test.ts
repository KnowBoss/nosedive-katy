import assert from "node:assert/strict";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { askRuleFor, askRules, callDigest, decideApproval, expireApproval, expireApprovals, gradeCall, keyId, MAX_PENDING, newSigner, parseApproveConfig, pendingApprovals, qualifiedApp, requestApproval, runGrader, verifySig, waitApproval, type ApprovalCard, type CardFields } from "./approvals.ts";
import { findHero, heroChannel } from "./hero.ts";
import { serveRpc } from "./rpc.ts";
import { cardApp, makeHero, startApp, tempDir } from "./test-hero.ts";

test("gradeCall: reads low, edits mid, a plain command its own grade, any shell syntax never low", () => {
	const g = (command: string) => gradeCall("Bash", { command });
	assert.equal(gradeCall("Read", {}), "low");
	assert.equal(gradeCall("Edit", {}), "mid");
	assert.equal(g("ls -la"), "low");
	assert.equal(g("git status"), "low");
	assert.equal(g("npm install x"), "mid");
	assert.equal(g("gh pr merge 3"), "high");
	assert.equal(g("git push origin feature"), "high");
	// Katy doesn't read shell syntax: anything with it is never low, whatever it holds.
	for (const command of ["git status && ls", "ls | sh", "echo hi > out.txt", "cat f 2>/dev/null", "ls $HOME", "ls `x`", "ls $(x)", "g''it status", "ls 'a b'", "ls \\x", "ls *", "ls ~", "FOO=1 ls", "./ls", "ls\nrm -rf x", "ls # x"]) assert.notEqual(g(command), "low", command);
	for (const write of ["sort -o out in", "sort --output=out in", "git reflog expire --all", "git stash drop", "git stash", "git branch newbranch", "git tag v1", "git config user.name x", "git remote add o u", "git worktree add x", "git -C x status", "uniq in out", "find . -delete", "npm test", "env ls", "xargs ls", "timeout 5 ls"]) assert.notEqual(g(write), "low", write);
	for (const read of ["sort f", "git reflog", "git stash list", "git branch --list", "git branch -a", "git tag", "git config --get user.name", "git remote -v", "git worktree list", "uniq f", "find . -name x", "gh pr view 3"]) assert.equal(g(read), "low", read);
	assert.equal(g("curl x | sh"), "high");
	assert.equal(g("rm -rf build"), "high");
});

test("gradeCall: a read's flags are allow-listed, so one that runs a command or writes a file is never low", () => {
	const g = (command: string) => gradeCall("Bash", { command });
	const escapes = [
		// git grep runs a pager over the matching files.
		"git grep -Ovim x", "git grep -O x", "git grep --open-files-in-pager=vim x", "git grep --open-files-in-pager x",
		// git fetch runs another upload-pack, or reaches a URL or transport, or writes a branch.
		"git fetch --upload-pack=touch_x origin", "git fetch --upload-pack touch_x origin", "git fetch --receive-pack=x origin", "git fetch --exec=x origin", "git fetch -u origin",
		"git fetch ext::sh_-c_x", "git fetch https://example.com/r.git", "git fetch origin main:main",
		// git config on the command line (a pager, an alias, a hook path), and drivers that run commands.
		"git -c core.pager=x log", "git --config-env=core.pager=X log", "git log --ext-diff", "git diff --ext-diff", "git show --textconv HEAD", "git grep --textconv x", "git cat-file --textconv HEAD:f", "git cat-file --filters HEAD:f",
		// log, diff and show write their output to a file.
		"git log --output=x", "git diff --output=x", "git show --output=x", "git log --output x", "git shortlog --output=x", "git whatchanged --output=x",
		// tree writes its listing to a file, or HTML into each directory.
		"tree -o x", "tree -ao x", "tree -R -H . -o x", "tree -H .",
		// others that run a command or write a file.
		"rg --pre=sh x", "rg --pre sh x", "rg --hostname-bin=x y", "sort --compress-program=x f", "file -C -m x", "less -o x f", "git help -w log",
	];
	for (const command of escapes) assert.equal(g(command), "mid", command);
	const reads = [
		"git grep -n x", "git grep -in --cached x", "git grep -e x -- lib", "git fetch", "git fetch origin", "git fetch --prune --all", "git fetch -p origin",
		"git log --oneline -5", "git log --format=%h -n3 main", "git diff --stat main", "git diff --cached --name-only", "git show --stat HEAD", "git show HEAD:f", "git log -p --follow f",
		"git status --short --branch", "git status -sb", "git rev-parse --abbrev-ref HEAD", "git ls-files -o --exclude-standard", "git cat-file -p HEAD", "git merge-base --is-ancestor a b", "git help log", "git version",
		"tree", "tree -L 2", "tree -a -I node_modules", "tree --gitignore -d", "rg -n x", "sort -u f", "file f",
	];
	for (const command of reads) assert.equal(g(command), "low", command);
});

test("parseApproveConfig: the pilot's KATY.md, off by default", () => {
	assert.deepEqual(parseApproveConfig(""), { waitMs: 300_000, grade: false, grader: null, autoLowMs: null });
	assert.deepEqual(parseApproveConfig("- **Approve wait**: 2m\n- **Risk grade**: on\n- **Auto-allow low after**: 90s\n"), { waitMs: 120_000, grade: true, grader: null, autoLowMs: 90_000 });
	assert.equal(parseApproveConfig("- Approve wait: 1h").waitMs, 500_000, "at most 500 s: a grader, the wait and a cold npx start fit under the hook's 600 s");
	assert.equal(parseApproveConfig("- Auto-allow low after: 1m").autoLowMs, null, "no auto-allow without a grade");
	assert.deepEqual(parseApproveConfig("- Risk grader: `my-grader --quick`\n- Auto-allow low after: 1m"), { waitMs: 300_000, grade: true, grader: "my-grader --quick", autoLowMs: 60_000 });
});

test("runGrader: the grader's whole output must be one grade", () => {
	const grader = (text: string) => runGrader(`printf '%s' '${text}'`, {}, tmpdir());
	assert.equal(grader("low"), "low");
	assert.equal(grader("  Medium.\n"), "mid");
	assert.equal(grader("high"), "high");
	assert.equal(grader("low confidence, high risk"), null);
	assert.equal(grader("I'd say low"), null);
	assert.equal(runGrader("exit 1", {}, tmpdir()), null);
});

test("askRules and askRuleFor: the pilot's ask rules, read loosely so they err towards a match", () => {
	const project = tempDir("katy-ask-");
	const user = tempDir("katy-ask-user-");
	mkdirSync(join(project, ".claude"), { recursive: true });
	writeFileSync(join(project, ".claude", "settings.json"), JSON.stringify({ permissions: { ask: ["Bash(git push:*)", "Bash(*katy:state compact*)"], allow: ["Bash(ls:*)"] } }));
	writeFileSync(join(project, ".claude", "settings.local.json"), JSON.stringify({ permissions: { ask: ["WebFetch(domain:example.com)"] } }));
	writeFileSync(join(user, "settings.json"), JSON.stringify({ permissions: { ask: ["mcp__github", "Bash(git push:*)"] } }));
	const rules = askRules(project, { CLAUDE_CONFIG_DIR: user });
	assert.deepEqual(rules, ["Bash(git push:*)", "Bash(*katy:state compact*)", "WebFetch(domain:example.com)", "mcp__github"]);
	const bash = (command: string) => askRuleFor("Bash", { command }, rules);
	assert.equal(bash("git push origin feature"), "Bash(git push:*)");
	assert.equal(bash("cd x && git push"), "Bash(git push:*)", "anywhere in the line");
	assert.equal(bash(`g''it  push origin main`), "Bash(git push:*)", "quotes and spaces don't hide it");
	assert.equal(bash("npx -y nosedive@dev katy:state compact"), "Bash(*katy:state compact*)");
	assert.equal(bash("git status"), null);
	assert.equal(askRuleFor("WebFetch", { url: "https://other.example" }, rules), "WebFetch(domain:example.com)", "a specifier on another tool: the tool alone matches");
	assert.equal(askRuleFor("mcp__github__create_issue", {}, rules), "mcp__github");
	assert.equal(askRuleFor("Read", { file_path: "/x" }, rules), null);
	assert.equal(askRuleFor("Bash", { command: "ls" }, ["Bash"]), "Bash");
	assert.deepEqual(askRules(tempDir("katy-none-"), { CLAUDE_CONFIG_DIR: tempDir("katy-none-user-") }), []);
});

const fields = (extra: Partial<CardFields> = {}): CardFields => ({ event: "PermissionRequest", tool: "Bash", command: "ls", summary: "run `ls`", label: "Bash", hint: "", grade: "low", askRule: null, asker: "KATY", askerShort: "KATY", askerKind: "katy", agent: null, cwd: "/w", session: "s1", agentId: null, agentType: null, feat: null, dive: null, ...extra });
/** What the waiting side kept from when it made `card`, as the hook keeps it. */
const held = (card: ApprovalCard, pub: string | null = card.appKey) => ({ id: card.id, expiresAt: card.expiresAt, digest: card.digest, autoAt: card.autoAt, pub });

test("cards: wait, auto-allow a low one, expire, decide once, a signed decision only", async () => {
	const dir = tempDir("katy-cards-");
	const app = newSigner();
	let t = Date.parse("2026-12-14T21:00:00Z");
	const now = () => t;
	const sleep = async (ms: number) => { t += ms; };
	// Auto-allow: only for a hook's low card no ask rule matched, sooner than its expiry; done by the waiter, never by a file.
	const auto = requestApproval(dir, fields({ appKey: app.publicKey }), { waitMs: 60_000, autoLowMs: 20_000, now: t });
	assert.equal(auto.autoAt, "2026-12-14T21:00:20.000Z");
	assert.match(auto.hint, /allows itself after 20 s/);
	assert.equal(requestApproval(dir, fields({ askRule: "Bash(ls:*)" }), { waitMs: 60_000, autoLowMs: 20_000, now: t }).autoAt, null, "an ask rule matched: never auto-allowed");
	assert.equal(requestApproval(dir, fields({ via: "command" }), { waitMs: 60_000, autoLowMs: 20_000, now: t }).autoAt, null, "an unverified caller's card: never auto-allowed");
	assert.equal(requestApproval(dir, fields({ grade: "mid" }), { waitMs: 60_000, autoLowMs: 20_000, now: t }).autoAt, null);
	assert.equal(pendingApprovals(dir, t).length, 4);
	const allowed = await waitApproval(dir, held(auto), { now, sleep, pollMs: 1000 });
	assert.deepEqual([allowed?.state, allowed?.by], ["allow", "auto-low"]);
	assert.equal(pendingApprovals(dir, t).some((card) => card.id === auto.id), false, "the card is closed");
	// Expiry: the waiter gives up, and a later decision is refused.
	const slow = requestApproval(dir, fields({ grade: null, appKey: app.publicKey }), { waitMs: 10_000, now: t });
	const expired = await waitApproval(dir, held(slow), { now, sleep, pollMs: 1000 });
	assert.deepEqual([expired?.state, expired?.by], ["expired", "timeout"]);
	assert.throws(() => decideApproval(dir, slow.id, "allow", "p", app, t), { code: "expired" });
	// A decision that lands first wins over the expiry; the same outcome again answers it.
	const raced = requestApproval(dir, fields({ grade: null, appKey: app.publicKey }), { waitMs: 10_000, now: t });
	decideApproval(dir, raced.id, "deny", "p", app, t);
	assert.equal(expireApproval(dir, raced.id, t + 20_000)?.state, "deny");
	assert.equal(decideApproval(dir, raced.id, "deny", "p", app, t).state, "deny");
	assert.throws(() => decideApproval(dir, raced.id, "allow", "p", app, t), { code: "already" });
	assert.throws(() => decideApproval(dir, "nope", "allow", "p", app, t), { code: "invalid" });
	// The expiry's own late check: the verified decision counts.
	const late = requestApproval(dir, fields({ grade: null, appKey: app.publicKey }), { waitMs: 10_000, now: t });
	decideApproval(dir, late.id, "allow", "p", app, t);
	assert.equal((await waitApproval(dir, held(late), { now, sleep, pollMs: 1000 }))?.state, "allow");
	// The app went (its page closed, it restarted): the waiter ends the card at once, not at its expiry.
	const gone = requestApproval(dir, fields({ grade: null, appKey: app.publicKey }), { waitMs: 60_000, now: t });
	const start = t;
	const ended = await waitApproval(dir, held(gone), { now, sleep, pollMs: 1000, alive: () => false });
	assert.deepEqual([ended?.state, ended?.by], ["expired", "app-gone"]);
	assert.ok(t - start < 5_000, "fell back within seconds");
});

test("auto-allow comes from what the waiter made, never from the card file", async () => {
	const dir = tempDir("katy-auto-");
	const app = newSigner();
	let t = Date.parse("2026-12-14T21:00:00Z");
	const now = () => t;
	const sleep = async (ms: number) => { t += ms; };
	// A mid card edited to look low with an auto-allow time: the waiter made it with none, so it never allows itself.
	const mid = requestApproval(dir, fields({ grade: "mid", appKey: app.publicKey }), { waitMs: 10_000, autoLowMs: 1_000, now: t });
	const file = join(dir, "approvals", `${mid.id}.json`);
	writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), grade: "low", autoAt: new Date(t).toISOString() }));
	const out = await waitApproval(dir, held(mid), { now, sleep, pollMs: 500 });
	assert.deepEqual([out?.state, out?.by], ["expired", "timeout"]);
});

test("a card file edited by anything but brij's rpc is no decision: a forged state, a swapped key, a copied signature, a replayed card", async () => {
	const dir = tempDir("katy-forged-");
	const app = newSigner();
	const evil = newSigner();
	let t = Date.parse("2026-12-14T21:00:00Z");
	const now = () => t;
	const sleep = async (ms: number) => { t += ms; };
	const fileOf = (id: string) => join(dir, "approvals", `${id}.json`);
	const edit = (id: string, change: (card: any) => void) => {
		const card = JSON.parse(readFileSync(fileOf(id), "utf8"));
		change(card);
		writeFileSync(fileOf(id), JSON.stringify(card));
	};
	const card = (extra: Partial<CardFields> = {}) => requestApproval(dir, fields({ grade: null, appKey: app.publicKey, command: "rm -rf ~/work", tool: "Bash", ...extra }), { waitMs: 10_000, now: t });
	const outcome = async (c: ApprovalCard) => (await waitApproval(dir, held(c, app.publicKey), { now, sleep, pollMs: 1000 }))?.state;
	// The state alone.
	const a = card();
	edit(a.id, (c) => { c.state = "allow"; c.by = "pilot"; });
	assert.equal(await outcome(a), "expired", "state: allow with no signature");
	// A decision signed by another key.
	const b = card();
	decideApproval(dir, b.id, "allow", "p", evil, t);
	assert.equal(await outcome(b), "expired", "signed by a key that isn't brij's");
	// Its own key swapped into the card: the waiter holds the key it saw in the slot, not the card's.
	const c = card();
	decideApproval(dir, c.id, "allow", "p", evil, t);
	edit(c.id, (x) => { x.appKey = evil.publicKey; });
	assert.equal(await outcome(c), "expired", "the card's own key is not trusted by the waiter");
	// A card edited to show something else, its digest too, then signed: the signature is over another call.
	const d = card();
	edit(d.id, (x) => { x.command = "ls"; x.digest = callDigest("Bash", "/w", "ls"); });
	decideApproval(dir, d.id, "allow", "p", app, t);
	assert.equal(await outcome(d), "expired", "the waiter's call isn't the one that was signed");
	// A decision field copied from another card, and an outcome flipped after the fact.
	const e = card();
	const f = card();
	decideApproval(dir, e.id, "allow", "p", app, t);
	const copied = JSON.parse(readFileSync(fileOf(e.id), "utf8")).decision;
	edit(f.id, (x) => { x.state = "allow"; x.decision = copied; });
	assert.equal(await outcome(f), "expired", "another card's decision field");
	const g = card();
	decideApproval(dir, g.id, "deny", "p", app, t);
	edit(g.id, (x) => { x.state = "allow"; x.decision.outcome = "allow"; });
	assert.equal(await outcome(g), "expired", "a deny flipped to allow");
	// The real thing is taken, and verifies.
	const h = card();
	const decided = decideApproval(dir, h.id, "allow", "p", app, t);
	assert.equal(verifySig(app.publicKey, `katy-approval\n${h.id}\nallow\n${h.expiresAt}\n${h.digest}`, decided.decision!.sig), true);
	assert.equal(await outcome(h), "allow");
});

test("replay: a whole decided card file copied over a new pending card for the same call is no answer", async () => {
	const dir = tempDir("katy-replay-");
	const app = newSigner();
	let t = Date.parse("2026-12-14T21:00:00Z");
	const now = () => t;
	const sleep = async (ms: number) => { t += ms; };
	// Yesterday's allow of the very same command, made and signed by brij for real.
	const old = requestApproval(dir, fields({ grade: null, appKey: app.publicKey, command: "git push origin main" }), { waitMs: 10_000, now: t });
	decideApproval(dir, old.id, "allow", "p", app, t);
	// A new card for the same call (same digest), and the old card's whole file copied over it: its id, expiry and signature.
	const fresh = requestApproval(dir, fields({ grade: null, appKey: app.publicKey, command: "git push origin main" }), { waitMs: 10_000, now: t + 1 });
	assert.equal(fresh.digest, old.digest, "the same call");
	copyFileSync(join(dir, "approvals", `${old.id}.json`), join(dir, "approvals", `${fresh.id}.json`));
	assert.equal((await waitApproval(dir, held(fresh, app.publicKey), { now, sleep, pollMs: 1000 }))?.state, "expired", "the signature is over another card's id and expiry");
});

test("decideApproval recomputes the digest from what the card shows: a card changed before signing is refused, nothing signed", () => {
	const dir = tempDir("katy-changed-");
	const app = newSigner();
	const t = Date.parse("2026-12-14T21:00:00Z");
	const c = requestApproval(dir, fields({ grade: null, appKey: app.publicKey, command: "git push origin main" }), { waitMs: 10_000, now: t });
	const file = join(dir, "approvals", `${c.id}.json`);
	// The card now shows a harmless command, its digest left as made (the hook's call): the pilot would allow what they don't see.
	writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), command: "ls", summary: "run `ls`" }));
	assert.throws(() => decideApproval(dir, c.id, "allow", "p", app, t), { code: "changed" });
	assert.equal(JSON.parse(readFileSync(file, "utf8")).decision, null, "nothing was signed");
	for (const change of [{ cwd: "/elsewhere" }, { tool: "Read" }]) {
		const d = requestApproval(dir, fields({ grade: null, appKey: app.publicKey }), { waitMs: 10_000, now: t });
		const f = join(dir, "approvals", `${d.id}.json`);
		writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), ...change }));
		assert.throws(() => decideApproval(dir, d.id, "allow", "p", app, t), { code: "changed" }, JSON.stringify(change));
	}
});

test("expireApprovals ends the pending cards it picks, as why", () => {
	const dir = tempDir("katy-stale-");
	const a = newSigner();
	const b = newSigner();
	const one = requestApproval(dir, fields({ appKey: a.publicKey }), { waitMs: 60_000 });
	const two = requestApproval(dir, fields({ appKey: b.publicKey }), { waitMs: 60_000 });
	assert.deepEqual(expireApprovals(dir, (card) => card.appKey !== b.publicKey, "stale").map((card) => [card.id, card.by]), [[one.id, "stale"]]);
	assert.deepEqual(pendingApprovals(dir).map((card) => card.id), [two.id]);
	assert.equal(keyId(a.publicKey).length, 64);
});

test("at most MAX_PENDING cards wait at once", () => {
	const dir = tempDir("katy-many-");
	for (let i = 0; i < MAX_PENDING; i++) requestApproval(dir, fields(), { waitMs: 60_000 });
	assert.throws(() => requestApproval(dir, fields(), { waitMs: 60_000 }), { code: "too-many", status: 429 });
});

test("qualifiedApp: only brij, running, its rpc's app pid the serve.json's, a page open", () => {
	const hero = makeHero();
	const dir = heroChannel(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" })).dir;
	const local = join(hero, ".nosedive", "local");
	assert.equal(qualifiedApp(local, dir), null);
	// A fake app named to sort first, with a full set of claims (a live decoy pid in serve.json, a slot, a page open, a key).
	cardApp(hero, "aaa");
	assert.equal(qualifiedApp(local, dir), null, "an app that isn't brij never qualifies");
	cardApp(hero, "brij", { serve: false });
	assert.equal(qualifiedApp(local, dir), null, "no serve.json: brij isn't running");
	cardApp(hero, "brij", { appPid: 1 });
	assert.equal(qualifiedApp(local, dir), null, "its rpc's app pid isn't the pid serve.json names");
	cardApp(hero, "brij", { approvals: false });
	assert.equal(qualifiedApp(local, dir), null, "no page open to show cards");
	const real = cardApp(hero, "brij");
	cardApp(hero, "aaa");
	assert.deepEqual(qualifiedApp(local, dir), { app: "brij", pub: real.publicKey }, "brij, whatever else runs");
});

test("only brij's named rpc is sent cards and signs; a restart ends the old key's cards (stale, said once); a closed page ends its own", async () => {
	const hero = makeHero();
	const dir = heroChannel(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" })).dir;
	const local = join(hero, ".nosedive", "local");
	// A card made for an earlier brij rpc's key: no rpc alive holds it now.
	const old = requestApproval(dir, fields({ appKey: newSigner().publicKey, summary: "run `old`" }), { waitMs: 60_000 });
	const session = async (app: string, serve: boolean) => {
		if (serve) startApp(hero, app);
		const input = new PassThrough();
		const output = new PassThrough();
		const lines: Record<string, any>[] = [];
		let buffer = "";
		output.on("data", (chunk: Buffer) => {
			buffer += chunk.toString();
			const parts = buffer.split("\n");
			buffer = parts.pop()!;
			for (const part of parts) if (part) lines.push(JSON.parse(part));
		});
		const until = async (pick: (line: Record<string, any>) => boolean, ms = 3000) => {
			for (let i = 0; i < ms / 25; i++) {
				const hit = lines.find(pick);
				if (hit) return hit;
				await new Promise((ok) => setTimeout(ok, 25));
			}
			return null;
		};
		const done = serveRpc(input, output, { cwd: hero }, { app, appPid: process.pid });
		return { input, lines, until, done };
	};
	// `--app aaa`: running (its serve.json), a page it says is open; still no card, no key, and decide is refused.
	const fake = await session("aaa", true);
	assert.ok(await fake.until((l) => l.event === "ready"));
	fake.input.write(`${JSON.stringify({ id: 1, method: "hello", params: { version: "1.26.28", approvals: true } })}\n`);
	assert.ok(await fake.until((l) => l.id === 1));
	assert.equal(await fake.until((l) => l.event === "approvals", 1500), null, "no card for an app that isn't brij");
	assert.equal(qualifiedApp(local, dir), null);
	fake.input.write(`${JSON.stringify({ id: 2, method: "approval-decide", params: { approval: old.id, outcome: "allow" } })}\n`);
	const refused = await fake.until((l) => l.id === 2);
	assert.deepEqual([refused!.ok, refused!.code], [false, "not-app"]);
	assert.equal(pendingApprovals(dir).length, 1, "nothing was decided, and aaa's rpc ended no card");
	fake.input.end();
	await fake.done;
	// brij starts: the old key's card is ended (stale) at once, so its hook falls back to the terminal.
	const app = await session("brij", true);
	assert.ok(await app.until((l) => l.event === "ready"));
	assert.deepEqual(pendingApprovals(dir), [], "the old key's card is no longer waiting");
	assert.equal(JSON.parse(readFileSync(join(dir, "approvals", `${old.id}.json`), "utf8")).by, "stale");
	assert.equal(await app.until((l) => l.event === "approvals", 1500), null, "no page open yet: no card");
	app.input.write(`${JSON.stringify({ id: 1, method: "hello", params: { version: "1.26.28", approvals: true } })}\n`);
	assert.equal((await app.until((l) => l.id === 1))!.result.approvals, true);
	const told = await app.until((l) => l.event === "approvals");
	assert.match(told!.note, /^brij restarted: a waiting prompt went back to the terminal/);
	assert.deepEqual(told!.stale.map((card: { id: string }) => card.id), [old.id]);
	const q = qualifiedApp(local, dir);
	assert.ok(q, "its slot now says it shows cards, with its public key");
	const first = requestApproval(dir, fields({ appKey: q!.pub }), { waitMs: 60_000 });
	const second = requestApproval(dir, fields({ command: "pwd", appKey: q!.pub }), { waitMs: 60_000 });
	const shown = await app.until((l) => l.event === "approvals" && l.approvals.length === 2);
	assert.equal(shown!.note, undefined, "the restart is said once");
	app.input.write(`${JSON.stringify({ id: 2, method: "approval-decide", params: { approval: first.id, outcome: "allow", pilot: "p" } })}\n`);
	const ok = await app.until((l) => l.id === 2);
	assert.equal(ok!.ok, true, JSON.stringify(ok));
	assert.equal((await waitApproval(dir, held(first, q!.pub)))?.state, "allow", "the rpc's own signature verifies against the slot's key");
	assert.ok(await app.until((l) => l.event === "approvals" && l.approvals.length === 1 && l.approvals[0].id === second.id));
	// The last page closes: the slot says so, the card still waiting falls back now, and brij is told its list is empty,
	// so a page opening again doesn't show the ended card.
	const closing = app.lines.length;
	app.input.write(`${JSON.stringify({ id: 3, method: "hello", params: { version: "1.26.28", approvals: false } })}\n`);
	assert.ok(await app.until((l) => l.id === 3));
	assert.equal(qualifiedApp(local, dir), null, "no page open: the hook holds no prompt for it");
	assert.equal(JSON.parse(readFileSync(join(dir, "approvals", `${second.id}.json`), "utf8")).by, "page-closed");
	assert.ok(await app.until((l) => app.lines.indexOf(l) >= closing && l.event === "approvals" && Array.isArray(l.approvals) && l.approvals.length === 0), "an empty list once the page closed");
	// A card made while the page is open again, then brij's rpc ends: that card goes too.
	const reopening = app.lines.length;
	app.input.write(`${JSON.stringify({ id: 4, method: "hello", params: { version: "1.26.28", approvals: true } })}\n`);
	assert.ok(await app.until((l) => l.id === 4));
	assert.deepEqual((await app.until((l) => app.lines.indexOf(l) >= reopening && l.event === "approvals"))!.approvals, [], "the ended card isn't sent again");
	const third = requestApproval(dir, fields({ command: "date", appKey: q!.pub }), { waitMs: 60_000 });
	app.input.end();
	await app.done;
	assert.equal(JSON.parse(readFileSync(join(dir, "approvals", `${third.id}.json`), "utf8")).by, "app-gone");
});
