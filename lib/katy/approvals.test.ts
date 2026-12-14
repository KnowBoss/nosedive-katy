import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { connectedApp, decideApproval, expireApproval, gradeCall, hardFloor, parseApproveConfig, pendingApprovals, requestApproval, simpleCommands, UNRESOLVED, waitApproval, type CardFields } from "./approvals.ts";
import { findHero, heroChannel } from "./hero.ts";
import { serveRpc } from "./rpc.ts";
import { makeHero, startApp, tempDir } from "./test-hero.ts";

test("simpleCommands reads a shell line as its simple commands", () => {
	assert.deepEqual(simpleCommands(`FOO=1 sudo -u root git -C 'a b' push && echo "x; y" | tee out 2>&1; (cd sub && rm -rf build) &`), [["git", "-C", "a b", "push"], ["echo", "x; y"], ["tee", "out"], ["cd", "sub"], ["rm", "-rf", "build"]]);
	assert.deepEqual(simpleCommands(`bash -c "git push origin main"`), [["git", "push", "origin", "main"]]);
	assert.deepEqual(simpleCommands("echo $(git branch -D old) `rm -rf /`"), [["git", "branch", "-D", "old"], ["rm", "-rf", "/"], ["echo", UNRESOLVED, UNRESOLVED]]);
	assert.deepEqual(simpleCommands("git push origin $BRANCH"), [["git", "push", "origin", `${UNRESOLVED}$BRANCH`]]);
	assert.deepEqual(simpleCommands("timeout 30 nice -n 5 rm -rf x > /dev/null"), [["rm", "-rf", "x"]]);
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
	assert.equal(floor("az group delete -n rg"), "changes Azure resources or permissions (az group delete)");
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
	assert.equal(parseApproveConfig("- Approve wait: 1h").waitMs, 540_000, "at most 9 minutes, inside the hook's timeout");
	assert.equal(parseApproveConfig("- Auto-allow low after: 1m").autoLowMs, null, "no auto-allow without a grade");
	assert.deepEqual(parseApproveConfig("- Risk grader: `my-grader --quick`\n- Auto-allow low after: 1m"), { waitMs: 300_000, grade: true, grader: "my-grader --quick", autoLowMs: 60_000 });
});

const fields = (extra: Partial<CardFields> = {}): CardFields => ({ event: "PermissionRequest", tool: "Bash", command: "ls", summary: "run `ls`", label: "Bash", hint: "", grade: "low", floor: null, asker: "KATY", askerShort: "KATY", askerKind: "katy", agent: null, cwd: "/w", session: "s1", agentId: null, agentType: null, feat: null, dive: null, ...extra });

test("cards: wait, auto-allow a low one, expire, decide once", async () => {
	const dir = tempDir("katy-cards-");
	let t = Date.parse("2026-12-14T21:00:00Z");
	const now = () => t;
	const sleep = async (ms: number) => { t += ms; };
	// Auto-allow: only for a low card with no floor, sooner than its expiry.
	const auto = requestApproval(dir, fields(), { waitMs: 60_000, autoLowMs: 20_000, now: t });
	assert.equal(auto.autoAt, "2026-12-14T21:00:20.000Z");
	assert.match(auto.hint, /allows itself after 20 s/);
	assert.equal(requestApproval(dir, fields({ floor: "deletes a tag", grade: "high" }), { waitMs: 60_000, autoLowMs: 20_000, now: t }).autoAt, null);
	assert.equal(requestApproval(dir, fields({ grade: "mid" }), { waitMs: 60_000, autoLowMs: 20_000, now: t }).autoAt, null);
	assert.equal(pendingApprovals(dir, t).length, 3);
	const allowed = await waitApproval(dir, auto.id, { now, sleep, pollMs: 1000 });
	assert.deepEqual([allowed?.state, allowed?.by], ["allow", "auto-low"]);
	// Expiry: the hook gives up, and a later decision is refused.
	const slow = requestApproval(dir, fields({ grade: null }), { waitMs: 10_000, now: t });
	const expired = await waitApproval(dir, slow.id, { now, sleep, pollMs: 1000 });
	assert.deepEqual([expired?.state, expired?.by], ["expired", "timeout"]);
	assert.throws(() => decideApproval(dir, slow.id, "allow", "p", t), { code: "expired" });
	// A decision that lands first wins over the expiry.
	const raced = requestApproval(dir, fields({ grade: null }), { waitMs: 10_000, now: t });
	decideApproval(dir, raced.id, "deny", "p", t);
	assert.equal(expireApproval(dir, raced.id, t + 20_000)?.state, "deny");
	assert.equal(decideApproval(dir, raced.id, "deny", "p", t).state, "deny", "the same outcome again answers it");
	assert.throws(() => decideApproval(dir, raced.id, "allow", "p", t), { code: "already" });
	assert.throws(() => decideApproval(dir, "nope", "allow", "p", t), { code: "invalid" });
});

test("a named rpc sends the pending cards on ready and whenever they change", async () => {
	const hero = makeHero();
	startApp(hero, "test-app");
	const dir = heroChannel(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" })).dir;
	const first = requestApproval(dir, fields(), { waitMs: 60_000 });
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
	const until = async (pick: (line: Record<string, any>) => boolean) => {
		for (let i = 0; i < 200; i++) {
			const hit = lines.find(pick);
			if (hit) return hit;
			await new Promise((ok) => setTimeout(ok, 25));
		}
		throw new Error("no such line");
	};
	const done = serveRpc(input, output, { cwd: hero }, { app: "test-app" });
	const ready = await until((line) => line.event === "ready");
	assert.deepEqual(ready.approvals.map((card: { id: string }) => card.id), [first.id]);
	// The app says it shows cards: recorded in its slot, so the permission hook counts it.
	assert.equal(connectedApp(join(hero, ".nosedive", "local"), dir), null);
	input.write(`${JSON.stringify({ id: 1, method: "hello", params: { version: "1.26.28", approvals: true } })}\n`);
	assert.equal((await until((line) => line.id === 1)).result.approvals, true);
	assert.equal(connectedApp(join(hero, ".nosedive", "local"), dir), "test-app");
	const second = requestApproval(dir, fields({ command: "pwd" }), { waitMs: 60_000 });
	const added = await until((line) => line.event === "approvals" && line.approvals.length === 2);
	assert.deepEqual(added.approvals.map((card: { id: string }) => card.id).sort(), [first.id, second.id].sort());
	decideApproval(dir, first.id, "allow", "p");
	const left = await until((line) => line.event === "approvals" && line.approvals.length === 1);
	assert.equal(left.approvals[0].id, second.id);
	input.end();
	await done;
});
