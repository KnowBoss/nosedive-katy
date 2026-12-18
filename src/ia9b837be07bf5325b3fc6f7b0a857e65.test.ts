import assert from "node:assert/strict";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { ia9b837be07bf5325b3fc6f7b0a857e65 as impl } from "./ia9b837be07bf5325b3fc6f7b0a857e65.ts";

// gh and az are off in tests (KATY_PR_WATCH_RUN=off): lib/katy/pr-watch.test.ts adds watches through a fake host.
test("watch-pr <url> [--katy-thread <id>] [--thread <comment-thread>] [--asked <user>] [--days <n>]", async () => {
	const { hero } = await hookedHero();
	const said = await runCommand("say", { session: "s1", text: "Asked on the PR.", title: "PR question" }, { cwd: hero });
	const thread = String(said.thread ?? said.id);
	const off = await runImpl(impl, hero, { url: "https://github.com/acme/widgets/pull/42", katyThread: thread, thread: "discussion_r1001", asked: "octocat" });
	assert.deepEqual([off.failed, off.json.ok, off.json.code], [true, false, "unreachable"]);
	assert.match(off.json.error, /couldn't read https:\/\/github.com\/acme\/widgets\/pull\/42, so it watches nothing: the gh CLI isn't installed/);
	const bad = await runImpl(impl, hero, { url: "https://github.com/acme/widgets/issues/42", katyThread: thread });
	assert.deepEqual([bad.failed, bad.json.code], [true, "invalid"]);
});
