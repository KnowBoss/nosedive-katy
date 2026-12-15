import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { agentHero, runImpl } from "../lib/katy/test-hero.ts";
import { i733410b3387f5120b45c7ae2eb5f10d5 as own } from "./i733410b3387f5120b45c7ae2eb5f10d5.ts";
import { ied04dfc2088c5c68837828fdef566c0c as push } from "./ied04dfc2088c5c68837828fdef566c0c.ts";
import { i4a4acb0af5d15f93a75608a152cbd489 as impl } from "./i4a4acb0af5d15f93a75608a152cbd489.ts";

test("adopt <agent> --reviewed <sha> [--repo <repo>] [--ff] [--dry-run]", async () => {
	const h = agentHero();
	try {
		const home = (await runImpl(own, h.dir, { name: "ada-stone", own: "hero", target: "work/x" })).json;
		assert.equal((await runImpl(impl, h.dir, { agent: "ada-stone", reviewed: "HEAD" })).json.code, "missing", "nothing pushed yet");
		const commit = (file: string) => {
			writeFileSync(join(home.worktree, file), `${file}\n`);
			h.git(home.worktree, "add", file);
			h.git(home.worktree, "commit", "-q", "-m", file);
		};
		commit("first.txt");
		const first = (await runImpl(push, h.dir, { worktree: home.worktree })).json;
		commit("second.txt");
		await runImpl(push, h.dir, { worktree: home.worktree });
		assert.equal((await runImpl(impl, h.dir, { agent: "ada-stone", reviewed: first.new })).json.code, "moved", "the branch moved since that review");
		const main = h.tip("main");
		const { json, failed } = await runImpl(impl, h.dir, { agent: "ada-stone", reviewed: h.tip(home.branch)!, ff: true });
		assert.equal(failed, false, json.error);
		assert.deepEqual([json.mode, json.target, json.pushed, json.commits.length], ["ff", "work/x", true, 2]);
		assert.equal(h.tip("work/x"), json.to);
		assert.equal(h.tip("main"), main, "main untouched");
		assert.equal((await runImpl(impl, h.dir, { agent: "milo-hart", reviewed: json.to })).json.code, "missing", "off the roster");
	} finally {
		h.restore();
		h.done();
	}
});
