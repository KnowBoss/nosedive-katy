import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { i1637f2cc25a05681a93035eb5b4320fb as katyOnlyHook } from "../../src/i1637f2cc25a05681a93035eb5b4320fb.ts";
import { findHero, heroChannel } from "./hero.ts";
import { chainReason, katyChain } from "./hooks.ts";
import { makeHero, runHook } from "./test-hero.ts";

const say = "npx -y nosedive@dev katy:say s1 --text-file say.md --reply-to 01a2";

test("katyChain: a katy command joined to anything else", () => {
	const refused: [string, string][] = [
		[`cat > say.md <<'EOF'\nIt's done && pushed; see "the PR".\nEOF\n${say}`, "a heredoc"],
		[`cat <<-EOF > say.md\n\tdone\n\tEOF\n${say}`, "a heredoc"],
		[`${say} && npx -y nosedive@dev katy:thread-title s1 01a2 "Build fails"`, "`&&`"],
		[`npx -y nosedive@dev katy:say s1 "one" ; npx -y nosedive@dev katy:say s1 "two"`, "`;`"],
		[`${say} || echo failed`, "`||`"],
		["npx -y nosedive@dev katy:status | tail -5", "a pipe `|`"],
		[`cd /tmp/hero && ${say}`, "`&&`"],
		[`echo hi\n${say}`, "a second command on a new line"],
		[`S=s1; npx -y nosedive@dev katy:say $S --text-file say.md`, "`;`"],
		["KATY_SESSION=s1 nosedive katy:wait s1 --timeout 3300 &", "a trailing `&`"],
		[`npx -y nosedive@dev katy:say s1 "$(cat say.md)"`, "a command substitution"],
		["npx -y nosedive@dev katy:say s1 `cat say.md`", "a command substitution"],
		["(cd /tmp && nosedive katy:status)", "a subshell"],
		["npx -y nosedive@dev katy:say s1 <<< 'hi'", "a here-string `<<<`"],
	];
	for (const [command, what] of refused) assert.equal(katyChain(command), what, command);

	const allowed = [
		say,
		"npx -y nosedive@dev katy:ask s1 --text-file say.md 01a3 01a4",
		"KATY_SESSION=s1 npx -y nosedive@dev katy:agent ada-voss --worktree /tmp/x",
		`npx -y nosedive@dev katy:say s1 "Built && pushed; next | later"`,
		"npx -y nosedive@dev katy:say s1 'it ran: a && b; c'",
		`npx -y nosedive@dev katy:say s1 "line one\nline two; && three"`,
		`npx -y nosedive@dev katy:say s1 "a \\"quoted\\" && b"`,
		"npx -y nosedive@dev katy:wait s1 --timeout 3300",
		"npx -y nosedive@dev katy:status 2>&1",
		`${say}\n`,
		"npx -y nosedive@dev katy:say s1 \\\n  --text-file say.md",
		"cd /tmp && git status; echo done | tail -1",
		"cat > say.md <<'EOF'\nnpx -y nosedive@dev katy:say s1 && x\nEOF",
		"grep -n katy:say lib/katy/playbook.ts | head",
		"echo 'npx nosedive katy:say s1' && ls",
	];
	for (const command of allowed) assert.equal(katyChain(command), null, command);
});

test("hook katy-only: a chained katy command is denied, to the agent, in any session", async () => {
	const hero = makeHero();
	const out = async (command: string, extra: Record<string, unknown> = {}) => {
		const lines = await runHook(katyOnlyHook, hero, JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, cwd: "/tmp", ...extra }));
		return lines.length ? JSON.parse(lines.join("\n")).hookSpecificOutput : null;
	};
	const chained = `cat > say.md <<'EOF'\nDone.\nEOF\n${say}`;
	for (const extra of [{}, { agent_id: "a-sub" }, { session_id: "s2" }]) {
		const denied = await out(chained, extra);
		assert.equal(denied.hookEventName, "PreToolUse");
		assert.equal(denied.permissionDecision, "deny");
		assert.equal(denied.permissionDecisionReason, `katy: ${chainReason("a heredoc")}`);
	}
	assert.match(chainReason("`&&`"), /^run a katy command on its own, never chained with anything else \(this one has `&&`\).*Write the text with your file-write tool \(Write\) to \.nosedive\/local\/katy\/drafts\/say\.md.*`npx -y nosedive@dev katy:say <session> --text-file say\.md`/);
	assert.equal(await out(say), null, "a plain say: nothing");
	assert.equal(await out(`npx -y nosedive@dev katy:say s1 "a && b"`, { agent_id: "a-sub" }), null, "quoted && in a subagent's plain say: nothing");
	assert.equal(await out("cd /tmp && ls"), null, "no katy command: nothing");

	// katy's own chained approval-recommend is denied before it marks the card: it never runs, so no mark may credit
	// a later call with it. A subagent's keeps its own deny and mark.
	const card = "01a27aba-0000-7000-8000-00000000c4a1";
	const recommend = `npx -y nosedive@dev katy:approval-recommend s1 ${card} approve "Reads the log."`;
	const marks = join(heroChannel(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" })).dir, "approvals", "marks");
	const marksOf = () => (existsSync(marks) ? readdirSync(marks).filter((name) => name.startsWith(`${card}.`)) : []);
	assert.equal((await out(`cd /tmp && ${recommend}`)).permissionDecisionReason, `katy: ${chainReason("`&&`")}`);
	assert.deepEqual(marksOf(), [], "katy's denied chained recommend: no mark");
	assert.match((await out(`cd /tmp && ${recommend}`, { agent_id: "a-sub" })).permissionDecisionReason, /^katy: only katy's own session recommends/);
	assert.equal(marksOf().length, 1, "a subagent's: its own deny, and its mark");
});
