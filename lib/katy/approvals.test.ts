import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { callDigest, connectedApp, decideApproval, expireApproval, gradeCall, hardFloor, MAX_PENDING, newSigner, parseApproveConfig, pendingApprovals, qualifiedApp, requestApproval, runGrader, simpleCommands, UNRESOLVED, verifySig, waitApproval, type CardFields } from "./approvals.ts";
import { findHero, heroChannel } from "./hero.ts";
import { serveRpc } from "./rpc.ts";
import { cardApp, makeHero, startApp, tempDir } from "./test-hero.ts";

test("simpleCommands reads a shell line as its simple commands", () => {
	assert.deepEqual(simpleCommands(`FOO=1 sudo -u root git -C 'a b' push && echo "x; y" | tee out 2>&1; (cd sub && rm -rf build) &`), [["git", "-C", "a b", "push"], ["echo", "x; y"], ["tee", "out"], ["cd", "sub"], ["rm", "-rf", "build"]]);
	assert.deepEqual(simpleCommands(`bash -c "git push origin main"`), [["git", "push", "origin", "main"]]);
	assert.deepEqual(simpleCommands("echo $(git branch -D old) `rm -rf /`"), [["git", "branch", "-D", "old"], ["rm", "-rf", "/"], ["echo", UNRESOLVED, UNRESOLVED]]);
	assert.deepEqual(simpleCommands("git push origin $BRANCH"), [["git", "push", "origin", `${UNRESOLVED}$BRANCH`]]);
	assert.deepEqual(simpleCommands("timeout 30 nice -n 5 rm -rf x > /dev/null"), [["rm", "-rf", "x"]]);
	assert.deepEqual(simpleCommands("echo hi | sh").map((w) => w[0]), ["echo", "\u0001shell"]);
});

test("hardFloor: pushes to the trunk, force without a lease, deletes, Azure writes, rm -rf outside temp", () => {
	const repo = tempDir("katy-floor-");
	const git = (...args: string[]) => spawnSync("git", ["-C", repo, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8" });
	git("init", "-q", "-b", "main");
	git("commit", "-q", "--allow-empty", "-m", "seed");
	git("update-ref", "refs/remotes/origin/develop", "HEAD");
	git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop");
	const floor = (command: string, cwd = repo) => hardFloor("Bash", { command }, cwd, { HOME: "/home/someone" });
	assert.equal(floor("git push"), "pushes to the trunk (main)", "no refspec on main");
	assert.equal(floor("git push origin HEAD"), "pushes to the trunk (main)");
	assert.equal(floor("git push origin feature:refs/heads/master"), "pushes to the trunk (master)");
	assert.equal(floor("git push origin develop"), "pushes to the trunk (develop)", "the remote's default branch");
	assert.equal(floor("git push origin feature"), null);
	assert.equal(floor("git push --force-with-lease origin feature"), null);
	assert.equal(floor("git push -fu origin feature"), "a force push without a lease");
	assert.equal(floor("git push origin +feature"), "a force push without a lease (+refspec)");
	assert.equal(floor("git push origin :feature"), "deletes a remote branch or tag (:ref)");
	assert.equal(floor("git push --all"), "pushes every branch, the trunk included");
	assert.equal(floor("git push origin $B"), "a push whose target the hook can't resolve (a variable or substitution)");
	git("checkout", "-q", "-b", "feature");
	assert.equal(floor("git push"), null, "no refspec on a feature branch");
	assert.equal(floor("git tag --delete v1"), "deletes a tag");
	assert.equal(floor("git branch -dr origin/x"), "deletes a branch");
	assert.equal(floor("git branch --list"), null);
	assert.equal(floor("az group delete -n rg"), "changes Azure resources or permissions, or isn't a read the hook knows (az group delete)");
	assert.equal(floor("az rest --method put --url x"), "an Azure REST PUT (az rest)");
	assert.equal(floor("az account set -s x"), null);
	assert.equal(floor("az vm show -n x"), null);
	assert.equal(floor("rm -rf ~/work"), "rm -rf outside the temp dirs (~/work)");
	assert.equal(floor("rm -rf /tmp/x /var/tmp/y"), null);
	assert.equal(floor("rm -rf /tmp"), "rm -rf outside the temp dirs (/tmp)", "a temp dir itself is not inside it");
	assert.equal(floor("rm -r x"), null, "not forced");
	assert.equal(floor("cd / && rm -rf tmp/../etc", "/tmp"), "rm -rf outside the temp dirs (tmp/../etc)");
	assert.equal(hardFloor("Write", { file_path: "/etc/passwd" }, repo), null, "only Bash");
});

test("gradeCall: a floor is high, reads low, the riskiest part of a command stands", () => {
	assert.equal(gradeCall("Read", {}, null), "low");
	assert.equal(gradeCall("Edit", {}, null), "mid");
	assert.equal(gradeCall("Bash", { command: "git status && ls | grep x" }, null), "low");
	assert.equal(gradeCall("Bash", { command: "ls && npm install x" }, null), "mid");
	assert.equal(gradeCall("Bash", { command: "ls; gh pr merge 3" }, null), "high");
	assert.equal(gradeCall("Bash", { command: "ls" }, "pushes to the trunk (main)"), "high");
});

test("parseApproveConfig: the pilot's KATY.md, off by default", () => {
	assert.deepEqual(parseApproveConfig(""), { waitMs: 300_000, grade: false, grader: null, autoLowMs: null });
	assert.deepEqual(parseApproveConfig("- **Approve wait**: 2m\n- **Risk grade**: on\n- **Auto-allow low after**: 90s\n"), { waitMs: 120_000, grade: true, grader: null, autoLowMs: 90_000 });
	assert.equal(parseApproveConfig("- Approve wait: 1h").waitMs, 500_000, "at most 500 s: a grader, the wait and a cold npx start fit under the hook's 600 s");
	assert.equal(parseApproveConfig("- Auto-allow low after: 1m").autoLowMs, null, "no auto-allow without a grade");
	assert.deepEqual(parseApproveConfig("- Risk grader: `my-grader --quick`\n- Auto-allow low after: 1m"), { waitMs: 300_000, grade: true, grader: "my-grader --quick", autoLowMs: 60_000 });
});


test("hardFloor: wrappers, aliases, glob refspecs, shells on scripts, az as an allow-list of reads", () => {
	const repo = tempDir("katy-floor2-");
	const git = (...args: string[]) => spawnSync("git", ["-C", repo, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8" });
	git("init", "-q", "-b", "feature");
	git("commit", "-q", "--allow-empty", "-m", "seed");
	const floor = (command: string) => hardFloor("Bash", { command }, repo, { HOME: "/home/someone" });
	// Wrappers read through by their own options.
	assert.match(floor("xargs -I {} git push origin {}")!, /can't resolve/);
	assert.match(floor("xargs -P 4 git push origin main")!, /trunk|can't resolve/);
	assert.equal(floor("timeout -s KILL 5 git push origin main"), "pushes to the trunk (main)");
	assert.equal(floor("timeout --signal=KILL 5 git push origin main"), "pushes to the trunk (main)");
	assert.equal(floor(`env -S "git push origin main"`), "pushes to the trunk (main)");
	assert.equal(floor("nice -n 5 nohup stdbuf -oL git push origin main"), "pushes to the trunk (main)");
	assert.equal(floor("env -i FOO=1 sudo -u root git push origin main"), "pushes to the trunk (main)");
	assert.match(floor("xargs --max-procs 4 git push origin main")!, /can't read through/, "a wrapper option it doesn't know: fail closed");
	assert.equal(floor("xargs --max-procs 4 echo hi"), null);
	// Glob refspecs, and aliases.
	assert.match(floor(`git push origin 'refs/heads/*:refs/heads/*'`)!, /glob refspec/);
	assert.equal(floor("git -c alias.p=push p origin main"), "pushes to the trunk (main)");
	assert.match(floor("git -c alias.p='!sh -c x' p")!, /shell command/);
	git("config", "alias.sendit", "push origin main");
	git("config", "alias.old", "branch -D");
	assert.equal(floor("git sendit"), "pushes to the trunk (main)");
	assert.equal(floor("git old x"), "deletes a branch");
	// A shell on a script or on stdin, and a name that can't be resolved.
	assert.match(floor(`echo "git push origin main" | sh`)!, /shell run on a script or on stdin/);
	assert.match(floor("sh script.sh")!, /shell run on a script or on stdin/);
	assert.match(floor("bash -s < x")!, /shell run on a script or on stdin/);
	assert.match(floor("source ./env.sh")!, /shell run on a script or on stdin/);
	assert.equal(floor(`bash -lc "git push origin main"`), "pushes to the trunk (main)");
	assert.match(floor("$GIT push origin x")!, /name the hook can't resolve/);
	assert.equal(floor("g''it push origin main"), "pushes to the trunk (main)", "quotes are read, not matched");
	// az: reads only.
	assert.equal(floor("az --only-show-errors group delete -n rg"), "changes Azure resources or permissions, or isn't a read the hook knows (az group delete)");
	assert.match(floor("az rest --method=put --url x")!, /REST PUT/);
	assert.match(floor("az rest -m put --url x")!, /REST PUT/);
	assert.match(floor("az rest --method post --url x")!, /REST POST/);
	assert.equal(floor("az rest --url x"), null);
	assert.equal(floor("az rest --method=get --url x"), null);
	for (const write of ["storage blob upload -f x", "storage blob delete-batch -s c", "webapp up", "acr build -r r .", "ad sp create-for-rbac -n x", "vm open-port -g g -n n --port 80", "vm run-command invoke -g g -n n", "role assignment create --role Owner"]) {
		assert.match(floor(`az ${write}`)!, /isn't a read|changes Azure/, `az ${write}`);
	}
	for (const read of ["vm list", "group show -n rg", "account show", "account set -s x", "vm get-instance-view -n x -g y", "--output json vm list", "login", "storage account show-connection-string -n x"]) assert.equal(floor(`az ${read}`), null, `az ${read}`);
	assert.match(floor("az --weird group delete")!, /option the hook doesn't know/);
	assert.match(floor("az $X delete")!, /can't resolve/);
});

test("gradeCall: a redirection or an assignment is never low; sort -o, sed w, reflog expire, stash drop are not reads", () => {
	const g = (command: string) => gradeCall("Bash", { command }, null);
	assert.equal(g("echo hi"), "low");
	assert.equal(g("echo hi > out.txt"), "mid");
	assert.equal(g("FOO=1 ls"), "mid");
	assert.equal(g("cat f 2>/dev/null"), "mid");
	for (const write of ["sort -o out in", "sort --output=out in", "sed -i s/a/b/ f", "sed 'w out' f", "sed 's/a/b/w out' f", "sed -f script f", "git reflog expire --all", "git reflog delete HEAD@{0}", "git stash clear", "git stash drop", "git stash", "git branch newbranch", "git tag v1", "git config user.name x", "git remote add o u", "git worktree add x", "uniq in out"]) assert.notEqual(g(write), "low", write);
	for (const read of ["sort f", "sed -n 1,5p f", "sed 's/a/b/g' f", "git reflog", "git stash list", "git branch --list", "git branch -a", "git tag", "git config --get user.name", "git remote -v", "git worktree list", "uniq f"]) assert.equal(g(read), "low", read);
	assert.equal(g("echo hi | sh"), "high");
	assert.equal(g("$X ls"), "high");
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

const fields = (extra: Partial<CardFields> = {}): CardFields => ({ event: "PermissionRequest", tool: "Bash", command: "ls", summary: "run `ls`", label: "Bash", hint: "", grade: "low", floor: null, asker: "KATY", askerShort: "KATY", askerKind: "katy", agent: null, cwd: "/w", session: "s1", agentId: null, agentType: null, feat: null, dive: null, ...extra });

test("cards: wait, auto-allow a low one, expire, decide once, a signed decision only", async () => {
	const dir = tempDir("katy-cards-");
	const app = newSigner();
	let t = Date.parse("2026-12-14T21:00:00Z");
	const now = () => t;
	const sleep = async (ms: number) => { t += ms; };
	// Auto-allow: only for a low card with no floor, sooner than its expiry; done by the waiting process, never by a file.
	const auto = requestApproval(dir, fields({ appKey: app.publicKey }), { waitMs: 60_000, autoLowMs: 20_000, now: t });
	assert.equal(auto.autoAt, "2026-12-14T21:00:20.000Z");
	assert.match(auto.hint, /allows itself after 20 s/);
	assert.equal(requestApproval(dir, fields({ floor: "deletes a tag", grade: "high" }), { waitMs: 60_000, autoLowMs: 20_000, now: t }).autoAt, null);
	assert.equal(requestApproval(dir, fields({ grade: "mid" }), { waitMs: 60_000, autoLowMs: 20_000, now: t }).autoAt, null);
	assert.equal(pendingApprovals(dir, t).length, 3);
	const allowed = await waitApproval(dir, auto.id, { now, sleep, pollMs: 1000 });
	assert.deepEqual([allowed?.state, allowed?.by], ["allow", "auto-low"]);
	assert.equal(pendingApprovals(dir, t).some((card) => card.id === auto.id), false, "the card is closed");
	// Expiry: the hook gives up, and a later decision is refused.
	const slow = requestApproval(dir, fields({ grade: null, appKey: app.publicKey }), { waitMs: 10_000, now: t });
	const expired = await waitApproval(dir, slow.id, { now, sleep, pollMs: 1000 });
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
	assert.equal((await waitApproval(dir, late.id, { now, sleep, pollMs: 1000 }))?.state, "allow");
});

test("a card file edited by anything but the app's rpc is no decision: a forged state, a swapped key, a changed call, a copied signature", async () => {
	const dir = tempDir("katy-forged-");
	const app = newSigner();
	const evil = newSigner();
	let t = Date.parse("2026-12-14T21:00:00Z");
	const now = () => t;
	const sleep = async (ms: number) => { t += ms; };
	const edit = (id: string, change: (card: any) => void) => {
		const file = join(dir, "approvals", `${id}.json`);
		const card = JSON.parse(readFileSync(file, "utf8"));
		change(card);
		writeFileSync(file, JSON.stringify(card));
	};
	const card = (extra: Partial<CardFields> = {}) => requestApproval(dir, fields({ grade: null, appKey: app.publicKey, command: "rm -rf ~/work", tool: "Bash", ...extra }), { waitMs: 10_000, now: t });
	const outcome = async (c: { id: string; digest: string }, expect = { pub: app.publicKey, digest: c.digest }) => (await waitApproval(dir, c.id, { now, sleep, pollMs: 1000, expect }))?.state;
	// The state alone.
	const a = card();
	edit(a.id, (c) => { c.state = "allow"; c.by = "pilot"; });
	assert.equal(await outcome(a), "expired", "state: allow with no signature");
	// A decision signed by another key.
	const b = card();
	decideApproval(dir, b.id, "allow", "p", evil, t);
	assert.equal(await outcome(b), "expired", "signed by a key that isn't the app's");
	// Its own key swapped into the card: the hook holds the key it saw in the slot, not the card's.
	const c = card();
	decideApproval(dir, c.id, "allow", "p", evil, t);
	edit(c.id, (x) => { x.appKey = evil.publicKey; });
	assert.equal(await outcome(c), "expired", "the card's own key is not trusted by the hook");
	// A card edited to show something else before the app signed it: the signature is over another call.
	const d = card();
	edit(d.id, (x) => { x.command = "ls"; x.digest = callDigest("Bash", "/w", "ls", null); });
	decideApproval(dir, d.id, "allow", "p", app, t);
	assert.equal(await outcome(d), "expired", "the hook's call isn't the one that was signed");
	// A signature copied from another card, and an outcome flipped after the fact.
	const e = card();
	const f = card();
	decideApproval(dir, e.id, "allow", "p", app, t);
	const copied = JSON.parse(readFileSync(join(dir, "approvals", `${e.id}.json`), "utf8")).decision;
	edit(f.id, (x) => { x.state = "allow"; x.decision = copied; });
	assert.equal(await outcome(f), "expired", "another card's signature");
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

test("at most MAX_PENDING cards wait at once", () => {
	const dir = tempDir("katy-many-");
	for (let i = 0; i < MAX_PENDING; i++) requestApproval(dir, fields(), { waitMs: 60_000 });
	assert.throws(() => requestApproval(dir, fields(), { waitMs: 60_000 }), { code: "too-many", status: 429 });
});

test("qualifiedApp: running, its rpc's app pid the serve.json's, a page open; a process that only runs katy:rpc --app <name> is none", () => {
	const hero = makeHero();
	const dir = heroChannel(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" })).dir;
	const local = join(hero, ".nosedive", "local");
	assert.equal(qualifiedApp(local, dir), null);
	cardApp(hero, "evil", { serve: false });
	assert.equal(qualifiedApp(local, dir, "evil"), null, "no serve.json: no running app");
	cardApp(hero, "evil", { appPid: 1 });
	assert.equal(qualifiedApp(local, dir, "evil"), null, "its rpc's app pid isn't the pid serve.json names");
	cardApp(hero, "evil", { approvals: false });
	assert.equal(qualifiedApp(local, dir, "evil"), null, "no page open to show cards");
	const real = cardApp(hero, "brij");
	assert.deepEqual(qualifiedApp(local, dir), { app: "brij", pub: real.publicKey });
	assert.equal(connectedApp(local, dir), "brij");
});

test("a named rpc is told no card and signs nothing for an app that isn't running; hello opens the page's cards", async () => {
	const hero = makeHero();
	const dir = heroChannel(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" })).dir;
	const first = requestApproval(dir, fields(), { waitMs: 60_000 });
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
	// `--app evil`: no serve.json. It gets no card on ready, none after hello, and decide is refused.
	const evil = await session("evil", false);
	assert.ok(await evil.until((l) => l.event === "ready"));
	assert.equal(evil.lines.find((l) => l.event === "ready")!.approvals, undefined, "ready names no card");
	evil.input.write(`${JSON.stringify({ id: 1, method: "hello", params: { version: "1.26.28", approvals: true } })}\n`);
	assert.ok(await evil.until((l) => l.id === 1));
	assert.equal(await evil.until((l) => l.event === "approvals", 1500), null, "no card for an app that isn't running");
	evil.input.write(`${JSON.stringify({ id: 2, method: "approval-decide", params: { approval: first.id, outcome: "allow" } })}\n`);
	const refused = await evil.until((l) => l.id === 2);
	assert.deepEqual([refused!.ok, refused!.code], [false, "not-app"]);
	assert.equal(pendingApprovals(dir).length, 1, "nothing was decided");
	evil.input.end();
	await evil.done;
	// The real app: running, a page open: the cards arrive, its decision is signed, and the card goes.
	const app = await session("brij", true);
	assert.ok(await app.until((l) => l.event === "ready"));
	assert.equal(await app.until((l) => l.event === "approvals", 1500), null, "no page open yet: no card");
	app.input.write(`${JSON.stringify({ id: 1, method: "hello", params: { version: "1.26.28", approvals: true } })}\n`);
	assert.equal((await app.until((l) => l.id === 1))!.result.approvals, true);
	const shown = await app.until((l) => l.event === "approvals");
	assert.deepEqual(shown!.approvals.map((card: { id: string }) => card.id), [first.id]);
	const local = join(hero, ".nosedive", "local");
	const q = qualifiedApp(local, dir, "brij");
	assert.ok(q, "its slot now says it shows cards, with its public key");
	const second = requestApproval(dir, fields({ command: "pwd", appKey: q!.pub }), { waitMs: 60_000 });
	assert.ok(await app.until((l) => l.event === "approvals" && l.approvals.length === 2));
	app.input.write(`${JSON.stringify({ id: 2, method: "approval-decide", params: { approval: first.id, outcome: "allow", pilot: "p" } })}\n`);
	const ok = await app.until((l) => l.id === 2);
	assert.equal(ok!.ok, true, JSON.stringify(ok));
	const waited = await waitApproval(dir, first.id, { expect: { pub: q!.pub, digest: first.digest } });
	assert.equal(waited?.state, "allow", "the rpc's own signature verifies against the slot's key");
	assert.ok(await app.until((l) => l.event === "approvals" && l.approvals.length === 1 && l.approvals[0].id === second.id));
	// A page closes: the slot says so.
	app.input.write(`${JSON.stringify({ id: 3, method: "hello", params: { version: "1.26.28", approvals: false } })}\n`);
	assert.ok(await app.until((l) => l.id === 3));
	assert.equal(qualifiedApp(local, dir, "brij"), null, "no page open: the hook holds no prompt for it");
	app.input.end();
	await app.done;
});
